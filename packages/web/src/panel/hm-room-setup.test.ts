import type { ApplyRequest, MeView, RoomView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import { DICTIONARIES } from "../i18n.ts";
import {
  configView,
  contactView,
  entityView,
  fail,
  ok,
  planView,
  roomView,
  sensorView,
  stateView,
} from "../../test/builders.ts";
import type { ClientMocks } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, scrolledBy, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { deepActive } from "./modal.ts";

const en = DICTIONARIES.en;

afterEach(unmountPanels);

const ADMIN: MeView = { role: "admin", name: "Parent" };

/** The raw config the setup loads: living with a sensor, a contact and limits. */
const CONFIG = {
  rooms: {
    living: {
      sensors: [{ ref: "ha:sensor.sofa", weight: 2 }],
      contacts: [{ ref: "ha:binary_sensor.garden_door", role: "window" }],
      limits: { min_c: 16, max_c: 22 },
      heat_request: "count",
      house_modes: "follow",
    },
  },
};

function living(over: Partial<RoomView> = {}): RoomView {
  return roomView({
    roomId: "living",
    name: "Living room",
    currentTemperature: 19.6,
    sensors: [sensorView({ ref: "ha:sensor.sofa", name: "Sofa corner", weight: 2 })],
    contacts: [contactView({ ref: "ha:binary_sensor.garden_door", name: "Garden door" })],
    limits: { minC: 16, maxC: 22 },
    houseModes: "follow",
    ...over,
  });
}

function house(over: Partial<StateView> = {}): StateView {
  return stateView({ revision: 3, rooms: [living()], ...over });
}

async function openSetup(
  me: MeView = ADMIN,
  client: Partial<ClientMocks> = {},
  confirm: () => boolean = () => true,
) {
  const panel = await mountTestPanel({
    me,
    confirm,
    state: house(),
    hash: "#/rooms/living",
    client: {
      config: vi.fn(() => Promise.resolve(ok(configView({ revision: 3, config: CONFIG })))),
      ...client,
    },
  });
  return { ...panel, setup: find(panel.app, "hm-room-page", "hm-room-setup") };
}

function type(input: HTMLElement, value: string): void {
  (input as HTMLInputElement).value = value;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

function choose(select: HTMLElement, value: string): void {
  (select as HTMLSelectElement).value = value;
  select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

/** The room entry of the config the last apply sent. */
function savedEntry(client: ClientMocks): Readonly<Record<string, unknown>> {
  const request = client.apply.mock.calls.at(-1)?.[0] as ApplyRequest | undefined;
  const rooms = request?.config?.rooms as Readonly<Record<string, Record<string, unknown>>>;
  return rooms.living ?? {};
}

async function save(setup: HTMLElement): Promise<void> {
  find(setup, "button.save").click();
  await settled(setup);
}

describe("hm-room-setup", () => {
  describe("family viewer", () => {
    it("shows every setup control disabled with the lock hint", async () => {
      const { setup } = await openSetup({ role: "family" });
      const controls = findAll(setup, ".setup input, .setup select, .setup button");
      expect(controls.length).toBeGreaterThan(0);
      expect(controls.every((control) => (control as HTMLInputElement).disabled)).toBe(true);
      expect(deepText(find(setup, ".setup .lock-hint"))).toBe(en["panel.locked"]);
    });

    it("does not read the config, which only admins may", async () => {
      const { client } = await openSetup({ role: "family" });
      expect(client.config).not.toHaveBeenCalled();
    });
  });

  describe("limits", () => {
    describe("With min 17 and max 24 saved", () => {
      it("saves rooms.<id>.limits { min_c: 17, max_c: 24 }", async () => {
        const { setup, client } = await openSetup();
        type(find(setup, "input.min"), "17");
        type(find(setup, "input.max"), "24");
        await settled(setup);
        await save(setup);
        expect(client.apply.mock.calls.at(-1)?.[0].expectedRevision).toBe(3);
        expect(savedEntry(client).limits).toEqual({ min_c: 17, max_c: 24 });
      });
    });

    describe("With limits_outside_valves", () => {
      it("shows it beside the limits", async () => {
        const refusal = fail("limits_outside_valves", { roomId: "living", min: "5", max: "30" });
        const { app, setup } = await openSetup(ADMIN, {
          apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(refusal)),
        });
        type(find(setup, "input.max"), "34");
        await settled(setup);
        await save(setup);
        const text = en["error.limits_outside_valves"]
          .replace("{roomId}", "living")
          .replace("{min}", "5")
          .replace("{max}", "30");
        expect(deepText(find(setup, '.field-error[data-field="limits"]'))).toBe(text);
        expect(maybe(app, ".toast")).toBeUndefined();
      });
    });
  });

  describe("sensors", () => {
    describe("With a temperature sensor picked", () => {
      it("asks for temperature sensors", async () => {
        const { setup, client } = await openSetup();
        find(setup, "hm-room-sensors", "button.add").click();
        await settled(setup);
        expect(client.entities).toHaveBeenCalledWith({
          domain: "sensor",
          deviceClass: ["temperature"],
        });
      });

      it("shows its name before it is saved, also in a question about the list", async () => {
        const picked = entityView({ entityId: "sensor.bookshelf", name: "Bookshelf" });
        const theirs = { sensors: [{ ref: "ha:sensor.bookshelf", weight: 3 }] };
        const { setup } = await openSetup(ADMIN, {
          entities: vi.fn<ApiClient["entities"]>(() => Promise.resolve(ok({ entities: [picked] }))),
          config: vi
            .fn<ApiClient["config"]>()
            .mockResolvedValueOnce(ok(configView({ revision: 3, config: CONFIG })))
            .mockResolvedValue(
              ok(configView({ revision: 4, config: { ...CONFIG, rooms: { living: theirs } } })),
            ),
          apply: vi.fn<ApiClient["apply"]>(() =>
            Promise.resolve(fail("revision_conflict", { expected: "3", actual: "4" })),
          ),
        });
        find(setup, "hm-room-sensors", "button.add").click();
        await settled(setup);
        find(setup, "hm-entity-picker", 'button.entity[data-entity="sensor.bookshelf"]').click();
        await settled(setup);
        const added = findAll(setup, "hm-room-sensors", ".sensor").at(-1);
        expect(added && deepText(find(added, ".name"))).toBe("Bookshelf");
        await save(setup);
        expect(deepText(find(setup, ".conflict .theirs"))).toContain("Bookshelf");
      });

      it("adds { ref: ha:<entity>, weight: 1 }", async () => {
        const { setup, client } = await openSetup(ADMIN, {
          entities: vi.fn<ApiClient["entities"]>(() =>
            Promise.resolve(ok({ entities: [entityView({ entityId: "sensor.bookshelf" })] })),
          ),
        });
        find(setup, "hm-room-sensors", "button.add").click();
        await settled(setup);
        find(setup, "hm-entity-picker", 'button.entity[data-entity="sensor.bookshelf"]').click();
        await settled(setup);
        await save(setup);
        expect(savedEntry(client).sensors).toEqual([
          { ref: "ha:sensor.sofa", weight: 2 },
          { ref: "ha:sensor.bookshelf", weight: 1 },
        ]);
      });
    });
  });

  describe("contacts", () => {
    describe("With a door picked as inner door", () => {
      it("shows its name before it is saved", async () => {
        const door = entityView({ entityId: "binary_sensor.hall_door", name: "Hallway door" });
        const { setup } = await openSetup(ADMIN, {
          entities: vi.fn<ApiClient["entities"]>(() => Promise.resolve(ok({ entities: [door] }))),
        });
        find(setup, "hm-room-contacts", "button.add").click();
        await settled(setup);
        find(
          setup,
          "hm-entity-picker",
          'button.entity[data-entity="binary_sensor.hall_door"]',
        ).click();
        await settled(setup);
        const added = findAll(setup, "hm-room-contacts", ".contact").at(-1);
        expect(added && deepText(find(added, ".name"))).toContain("Hallway door");
      });

      it("asks for binary sensors of classes window, door and opening", async () => {
        const { setup, client } = await openSetup();
        find(setup, "hm-room-contacts", "button.add").click();
        await settled(setup);
        expect(client.entities).toHaveBeenCalledWith({
          domain: "binary_sensor",
          deviceClass: ["window", "door", "opening"],
        });
      });

      it("adds { ref, role: inner_door }", async () => {
        const door = entityView({
          entityId: "binary_sensor.hall_door",
          name: "Hallway door",
          deviceClass: "door",
        });
        const { setup, client } = await openSetup(ADMIN, {
          entities: vi.fn<ApiClient["entities"]>(() => Promise.resolve(ok({ entities: [door] }))),
        });
        find(setup, "hm-room-contacts", "button.add").click();
        await settled(setup);
        find(
          setup,
          "hm-entity-picker",
          'button.entity[data-entity="binary_sensor.hall_door"]',
        ).click();
        await settled(setup);
        const row = findAll(setup, "hm-room-contacts", ".contact").at(-1);
        if (row === undefined) throw new Error("no contact row");
        choose(find(row, "select.role"), "inner_door");
        await settled(setup);
        await save(setup);
        expect(savedEntry(client).contacts).toEqual([
          { ref: "ha:binary_sensor.garden_door", role: "window" },
          { ref: "ha:binary_sensor.hall_door", role: "inner_door" },
        ]);
      });
    });
  });

  describe("conflict (Review Focus 3)", () => {
    /** A client on which another admin has saved `entry` as living's before this form's save. */
    const conflicting = (entry: unknown, first: Readonly<Record<string, unknown>> = CONFIG) => {
      const fresh = { ...first, rooms: entry === undefined ? {} : { living: entry } };
      return {
        config: vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(ok(configView({ revision: 3, config: first })))
          .mockResolvedValue(ok(configView({ revision: 4, config: fresh }))),
        apply: vi.fn<ApiClient["apply"]>((request) =>
          Promise.resolve(
            request.expectedRevision === 4
              ? ok(planView({ revision: 5 }))
              : fail("revision_conflict", { expected: "3", actual: "4" }),
          ),
        ),
      };
    };
    const LIMITS_ELSEWHERE = { ...CONFIG.rooms.living, limits: { min_c: 18, max_c: 21 } };
    const addSensor = async (setup: HTMLElement): Promise<void> => {
      find(setup, "hm-room-sensors", "button.add").click();
      await settled(setup);
      setup.dispatchEvent(
        new CustomEvent("hm-pick-entity", {
          detail: { entityId: "sensor.bookshelf", name: "Bookshelf" },
        }),
      );
      await settled(setup);
    };
    const SENSORS = [
      { ref: "ha:sensor.sofa", weight: 2 },
      { ref: "ha:sensor.bookshelf", weight: 1 },
    ];

    describe("With a limit changed elsewhere while the sensors were edited", () => {
      it("keeps the edited sensors", async () => {
        const { setup, client } = await openSetup(ADMIN, conflicting(LIMITS_ELSEWHERE));
        await addSensor(setup);
        await save(setup);
        expect(savedEntry(client)).toMatchObject({
          sensors: SENSORS,
          limits: { min_c: 18, max_c: 21 },
        });
        expect((find(setup, "input.max") as HTMLInputElement).value).toBe("21");
      });
    });

    describe("With the room's whole entry removed elsewhere while the sensors were edited", () => {
      it("keeps the edited sensors", async () => {
        const { setup, client } = await openSetup(ADMIN, conflicting(undefined));
        await addSensor(setup);
        await save(setup);
        expect(client.apply).toHaveBeenCalledTimes(1);
        expect(findAll(setup, "hm-room-sensors", ".sensor")).toHaveLength(2);
        find(setup, '.conflict[data-field="sensors"] button.keep-mine').click();
        await settled(setup);
        await save(setup);
        expect(savedEntry(client).sensors).toEqual(SENSORS);
      });
    });

    describe("With the same limit changed elsewhere", () => {
      const both = async () => {
        const panel = await openSetup(ADMIN, conflicting(LIMITS_ELSEWHERE));
        type(find(panel.setup, "input.max"), "24");
        await settled(panel.setup);
        find(panel.setup, "button.save").focus();
        await save(panel.setup);
        return panel;
      };
      const saveButton = (setup: HTMLElement) => find(setup, "button.save") as HTMLButtonElement;

      it("shows the other value, and Save is disabled until one is chosen", async () => {
        const { setup, client } = await both();
        expect(client.apply).toHaveBeenCalledTimes(1);
        expect((find(setup, "input.max") as HTMLInputElement).value).toBe("24");
        expect(deepText(find(setup, ".outcome"))).toBe(en["panel.setup.changed_same"]);
        const asked = find(setup, '.conflict[data-field="limits"]');
        expect(deepText(asked)).toContain("18.0 °C to 21.0 °C");
        expect(saveButton(setup).disabled).toBe(true);
        expect(deepText(find(setup, ".bar"))).toContain(en["panel.conflict.choose"]);
        find(asked, "button.keep-mine").click();
        await settled(setup);
        expect(saveButton(setup).disabled).toBe(false);
      });
      it("Use theirs puts their limits into the form", async () => {
        const { setup } = await both();
        find(setup, ".conflict button.use-theirs").click();
        await settled(setup);
        expect((find(setup, "input.min") as HTMLInputElement).value).toBe("18");
        expect((find(setup, "input.max") as HTMLInputElement).value).toBe("21");
        expect(maybe(setup, ".bar")).toBeUndefined();
      });
      it("Use theirs shows in a select whose value was picked by hand before", async () => {
        const theirs = { ...CONFIG.rooms.living, override_max_h: 4 };
        const { setup } = await openSetup(ADMIN, conflicting(theirs));
        const longest = find(setup, "select.longest") as HTMLSelectElement;
        choose(longest, "4");
        await settled(setup);
        choose(longest, "8");
        await settled(setup);
        await save(setup);
        find(setup, ".conflict button.use-theirs").click();
        await settled(setup);
        expect(longest.value).toBe("4");
      });
      it("Use theirs shows in a contact's role picked by hand before", async () => {
        const theirs = {
          ...CONFIG.rooms.living,
          contacts: [{ ref: "ha:binary_sensor.garden_door", role: "inner_door" }],
        };
        const { setup } = await openSetup(ADMIN, conflicting(theirs));
        const role = find(setup, "hm-room-contacts", "select.role") as HTMLSelectElement;
        for (const value of ["inner_door", "window"]) {
          choose(role, value);
          await settled(setup);
        }
        find(setup, "hm-room-contacts", "button.add").click();
        await settled(setup);
        setup.dispatchEvent(
          new CustomEvent("hm-pick-entity", {
            detail: { entityId: "binary_sensor.bay", name: "Bay window" },
          }),
        );
        await settled(setup);
        await save(setup);
        find(setup, '.conflict[data-field="contacts"] button.use-theirs').click();
        await settled(setup);
        expect(findAll(setup, "hm-room-contacts", "select.role")).toEqual([role]);
        expect(role.value).toBe("inner_door");
      });
      it("the focus goes from Save to the question, and after the answer back to Save", async () => {
        let setup: HTMLElement = document.body;
        const scrolled = await scrolledBy(async () => {
          ({ setup } = await both());
        });
        const question = find(setup, ".conflict");
        expect(scrolled).toEqual([[question, { block: "nearest" }]]);
        expect(deepActive(document)).toBe(question);
        // A second Enter does not answer it: it is no control, and it says what is asked.
        expect(question.matches("button")).toBe(false);
        const text = question.getAttribute("aria-describedby") ?? "";
        expect(deepText(find(setup, `[id="${text}"]`))).toContain("Theirs:");
        find(setup, ".conflict button.keep-mine").focus();
        const again = await scrolledBy(async () => {
          find(setup, ".conflict button.keep-mine").click();
          await settled(setup);
        });
        expect(deepActive(document)).toBe(saveButton(setup));
        expect(again).toEqual([]);
      });
    });

    describe("With one preset changed by each side", () => {
      it("keeps both and asks nothing", async () => {
        const theirs = { ...CONFIG.rooms.living, presets: { eco: 16 } };
        const { setup, client } = await openSetup(ADMIN, conflicting(theirs));
        type(find(setup, 'input[data-preset="comfort"]'), "23");
        await settled(setup);
        await save(setup);
        expect(maybe(setup, ".conflict")).toBeUndefined();
        expect(deepText(find(setup, ".outcome"))).toBe(en["panel.setup.changes_added"]);
        expect((find(setup, 'input[data-preset="eco"]') as HTMLInputElement).value).toBe("16");
        await save(setup);
        expect(savedEntry(client).presets).toEqual({ comfort: 23, eco: 16 });
      });
    });

    describe("With a preset both changed", () => {
      const both = async () => {
        const theirs = { ...CONFIG.rooms.living, presets: { comfort: 19.5, eco: 16 } };
        const panel = await openSetup(ADMIN, conflicting(theirs));
        type(find(panel.setup, 'input[data-preset="comfort"]'), "23");
        await settled(panel.setup);
        await save(panel.setup);
        return panel;
      };
      it("says that the form still shows this person's, and names the preset", async () => {
        const { setup } = await both();
        const note = find(setup, '.conflict[data-field="presets"]');
        expect(deepText(find(note, ".mine"))).toBe(
          en["panel.conflict.mine"].replace("{what}", `${en["panel.setup.presets"]}, Comfort`),
        );
        expect(deepText(find(note, ".theirs"))).toBe("Theirs: Comfort 19.5 °C");
        const input = find(setup, 'input[data-preset="comfort"]') as HTMLInputElement;
        expect(input.value).toBe("23");
      });
      it("Keep mine keeps the other person's other preset", async () => {
        const { setup, client } = await both();
        find(setup, ".conflict button.keep-mine").click();
        await settled(setup);
        await save(setup);
        expect(savedEntry(client).presets).toEqual({ comfort: 23, eco: 16 });
      });
    });

    describe("With Comfort cleared, and the house's Comfort raised elsewhere", () => {
      const comfort = (setup: HTMLElement) =>
        find(setup, 'input.preset[data-preset="comfort"]') as HTMLInputElement;
      const cleared = async () => {
        const entry = { ...CONFIG.rooms.living, presets: { comfort: 21 } };
        const first = { presets: { comfort: 20 }, rooms: { living: entry } };
        const mocks = conflicting(entry, first);
        mocks.config.mockResolvedValue(
          ok(configView({ revision: 4, config: { ...first, presets: { comfort: 26 } } })),
        );
        const panel = await openSetup(ADMIN, mocks);
        type(comfort(panel.setup), "");
        await settled(panel.setup);
        expect(comfort(panel.setup).placeholder).toBe("20");
        await save(panel.setup);
        return panel;
      };

      it("saves nothing at first, and shows the new value", async () => {
        const { setup, client } = await cleared();
        expect(client.apply).toHaveBeenCalledTimes(1);
        expect(comfort(setup).value).toBe("");
        expect(comfort(setup).placeholder).toBe("26");
        expect(deepText(find(setup, ".outcome"))).toBe(
          `${en["panel.setup.not_saved"]} ${en["panel.followed.house"].replace("{what}", "Comfort")}`,
        );
        expect(deepText(find(setup, ".bar"))).toContain(en["panel.setup.save_again"]);
      });

      it("saves at the next press", async () => {
        const { setup, client } = await cleared();
        await save(setup);
        expect(client.apply).toHaveBeenCalledTimes(2);
        expect(savedEntry(client).presets).toBeUndefined();
        expect(maybe(setup, ".bar")).toBeUndefined();
      });
    });

    describe("With several fields changed on both sides", () => {
      it("shows the other person's value of each as text", async () => {
        const networks = [
          { id: "a", name: "Wing A" },
          { id: "b", name: "Wing B" },
        ];
        const theirs = {
          contacts: [{ ref: "ha:binary_sensor.garden_door", role: "inner_door" }],
          limits: { min_c: 18, max_c: 21 },
          override_max_h: 4,
          heat_network: "a",
          presets: { comfort: 21 },
        };
        const { setup } = await openSetup(
          ADMIN,
          conflicting(theirs, { ...CONFIG, heat_networks: networks }),
        );
        await addSensor(setup);
        find(setup, "hm-room-contacts", "button.remove").click();
        type(find(setup, "input.max"), "24");
        choose(find(setup, "select.longest"), "8");
        choose(find(setup, "select.heat-network"), "b");
        type(find(setup, 'input[data-preset="comfort"]'), "20");
        await settled(setup);
        await save(setup);
        const shown = Object.fromEntries(
          findAll(setup, ".conflict").map(
            (asked) => [asked.dataset.field ?? "", deepText(find(asked, ".theirs"))] as const,
          ),
        );
        const elsewhere = (value: string) => en["panel.conflict.theirs"].replace("{value}", value);
        expect(shown).toEqual({
          sensors: elsewhere(en["panel.conflict.empty"]),
          contacts: elsewhere(`Garden door · ${en["panel.contacts.role.inner_door"]}`),
          limits: elsewhere("18.0 °C to 21.0 °C"),
          longest: elsewhere("4 h"),
          heat_network: elsewhere("Wing A"),
          presets: elsewhere("Comfort 21.0 °C"),
        });
      });
    });
  });

  describe("resync", () => {
    describe("With Resync valves pressed", () => {
      it("calls resync with the room id", async () => {
        const { setup, client } = await openSetup();
        find(setup, "button.resync").click();
        await settled(setup);
        expect(client.resync).toHaveBeenCalledWith("living");
      });
    });
  });

  describe("live update (Review Focus 2)", () => {
    describe("With a half-typed max and a state message", () => {
      it("keeps the typed value", async () => {
        const { setup, client, push } = await openSetup();
        const max = find(setup, "input.max") as HTMLInputElement;
        type(max, "2");
        await settled(setup);
        await push(house({ revision: 4, rooms: [living({ currentTemperature: 19.8 })] }));
        expect(find(setup, "input.max")).toBe(max);
        expect(max.value).toBe("2");
        expect(client.config).toHaveBeenCalledTimes(1);
      });
    });

    describe("With 24. typed against a saved 24 and a new revision", () => {
      it("keeps 24. in the input", async () => {
        const at24 = {
          rooms: { living: { ...CONFIG.rooms.living, limits: { min_c: 16, max_c: 24 } } },
        };
        const config = vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(ok(configView({ revision: 3, config: at24 })))
          .mockResolvedValue(ok(configView({ revision: 4, config: at24 })));
        const { setup, push } = await openSetup(ADMIN, { config });
        type(find(setup, "input.max"), "24.");
        await settled(setup);
        await push(house({ revision: 4, rooms: [living({ currentTemperature: 19.8 })] }));
        expect((find(setup, "input.max") as HTMLInputElement).value).toBe("24.");
      });
    });
  });

  describe("save in flight", () => {
    describe("With a save not yet answered", () => {
      it("disables the sensors' and contacts' controls", async () => {
        let answer: (result: Awaited<ReturnType<ApiClient["apply"]>>) => void = () => undefined;
        const { setup } = await openSetup(ADMIN, {
          apply: vi.fn<ApiClient["apply"]>(
            () =>
              new Promise((resolve) => {
                answer = resolve;
              }),
          ),
        });
        type(find(setup, "input.max"), "24");
        await settled(setup);
        await save(setup);
        const controls = [
          ...findAll(setup, "hm-room-sensors", "input, button"),
          ...findAll(setup, "hm-room-contacts", "select, button"),
        ];
        expect(controls.length).toBeGreaterThanOrEqual(6);
        expect(controls.every((control) => (control as HTMLInputElement).disabled)).toBe(true);
        answer(fail("revision_conflict", { expected: "3", actual: "4" }));
        await settled(setup);
      });
    });
  });

  describe("discard, with unsaved changes (M4)", () => {
    it("asks first", async () => {
      const confirm = vi.fn(() => false);
      const { app, setup } = await openSetup(ADMIN, {}, confirm);
      type(find(setup, "input.max"), "24");
      await settled(app);
      find(setup, ".bar button.discard").click();
      await settled(app);
      expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.discard_question"]);
      expect((find(setup, "input.max") as HTMLInputElement).value).toBe("24");
      confirm.mockReturnValue(true);
      find(setup, ".bar button.discard").click();
      await settled(app);
      expect((find(setup, "input.max") as HTMLInputElement).value).toBe("22");
    });
  });

  describe("a draft exists", () => {
    const edited = async () => {
      const panel = await openSetup(ADMIN, {
        entities: vi.fn(() =>
          Promise.resolve(ok({ entities: [entityView({ entityId: "sensor.bookshelf" })] })),
        ),
      });
      const reports: boolean[] = [];
      panel.app.addEventListener("hm-draft-changed", (event) => {
        reports.push(event.detail.changed);
      });
      type(find(panel.setup, "input.max"), "24");
      await settled(panel.app);
      return { ...panel, reports };
    };
    it("a bar with Save and Discard stays in view and says changes are not saved", async () => {
      const { setup } = await edited();
      const bar = find(setup, ".bar");
      expect(deepText(bar)).toContain(en["panel.setup.unsaved"]);
      expect(maybe(setup, ".bar button.save")).toBeDefined();
      expect(maybe(setup, ".bar button.discard")).toBeDefined();
      expect(getComputedStyle(bar).position).toBe("fixed");
    });
    it("added sensors and contacts are marked as not saved", async () => {
      const { app, setup } = await edited();
      expect(maybe(setup, "hm-room-sensors", ".unsaved")).toBeUndefined();
      for (const [list, ref] of [
        ["hm-room-sensors", "sensor.bookshelf"],
        ["hm-room-contacts", "binary_sensor.bay"],
      ] as const) {
        find(setup, list, "button.add").click();
        await settled(app);
        setup.dispatchEvent(
          new CustomEvent("hm-pick-entity", { detail: { entityId: ref, name: ref } }),
        );
        await settled(app);
        const marks = findAll(setup, list, ".unsaved");
        expect(marks.map(deepText)).toEqual([en["panel.setup.new"]]);
      }
    });
    it("reports the draft to hm-app (hm-draft-changed)", async () => {
      const { app, setup, reports } = await edited();
      expect(reports).toEqual([true]);
      find(setup, ".bar button.discard").click();
      await settled(app);
      expect(reports).toEqual([true, false]);
    });
    it("a save without an answer keeps the bar and says that it may be saved", async () => {
      const { app, setup } = await openSetup(ADMIN, {
        config: vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(ok(configView({ revision: 3, config: CONFIG })))
          .mockResolvedValue(fail("network")),
        apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(fail("network"))),
      });
      type(find(setup, "input.max"), "24");
      await settled(app);
      await save(setup);
      expect(deepText(find(setup, ".bar"))).toContain(en["panel.setup.unanswered"]);
      expect(deepText(find(setup, ".outcome"))).toContain(en["panel.setup.maybe_saved"]);
      expect((find(setup, "input.max") as HTMLInputElement).disabled).toBe(false);
    });
    it("a refused save keeps the bar and says so there", async () => {
      const { app, setup } = await openSetup(ADMIN, {
        apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(fail("store_locked"))),
      });
      type(find(setup, "input.max"), "24");
      await settled(app);
      await save(setup);
      expect(deepText(find(setup, ".bar"))).toContain(en["panel.setup.refused"]);
    });

    describe("a new edit after a refusal", () => {
      const refused = async () => {
        const panel = await openSetup(ADMIN, {
          apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(fail("store_locked"))),
        });
        type(find(panel.setup, "input.max"), "24");
        await settled(panel.app);
        await save(panel.setup);
        return panel;
      };
      it("is not said to be refused", async () => {
        const { app, setup } = await refused();
        type(find(setup, "input.max"), "25");
        await settled(app);
        expect(deepText(find(setup, ".bar"))).toContain(en["panel.setup.unsaved"]);
        expect(maybe(setup, ".form-error")).toBeUndefined();
      });
      it("nor is one after Discard, which takes the refusal away", async () => {
        const { app, setup } = await refused();
        find(setup, ".bar button.discard").click();
        await settled(app);
        expect(maybe(setup, ".form-error")).toBeUndefined();
        type(find(setup, "input.max"), "25");
        await settled(app);
        expect(deepText(find(setup, ".bar"))).toContain(en["panel.setup.unsaved"]);
      });
    });

    describe("saved or discarded from the bar", () => {
      it.each(["save", "discard"])("%s: the focus goes to the setup's heading", async (button) => {
        const { app, setup } = await edited();
        find(setup, `.bar button.${button}`).focus();
        find(setup, `.bar button.${button}`).click();
        await settled(app);
        expect(maybe(setup, ".bar")).toBeUndefined();
        expect(deepActive(document)).toBe(find(setup, ".setup h3"));
      });
    });

    describe("taken back, so that nothing differs", () => {
      const at = (revision: number, max: number) =>
        ok(
          configView({
            revision,
            config: {
              rooms: { living: { ...CONFIG.rooms.living, limits: { min_c: 16, max_c: max } } },
            },
          }),
        );
      /** To another control of the form: such a move is not heard outside the shadow root. */
      const leave = (setup: HTMLElement): void => {
        find(setup, "select.house-modes").focus();
      };
      const max = (setup: HTMLElement) => find(setup, "input.max") as HTMLInputElement;
      it("follows the configuration again once the input loses the focus", async () => {
        const config = vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(at(3, 22))
          .mockResolvedValue(at(4, 21));
        const { app, setup, push } = await openSetup(ADMIN, { config });
        max(setup).focus();
        type(max(setup), "24");
        type(max(setup), "22");
        await settled(app);
        await push(house({ revision: 4 }));
        expect(max(setup).value).toBe("22");
        leave(setup);
        await settled(app);
        expect(max(setup).value).toBe("21");
      });
      it("the same for a preset", async () => {
        const config = vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(at(3, 22))
          .mockResolvedValue(at(4, 21));
        const { app, setup, push } = await openSetup(ADMIN, { config });
        const eco = find(setup, 'input[data-preset="eco"]');
        eco.focus();
        type(eco, "18");
        type(eco, "");
        await settled(app);
        await push(house({ revision: 4 }));
        leave(setup);
        await settled(app);
        expect(max(setup).value).toBe("21");
      });
      it("a change that still differs stays", async () => {
        const { app, setup } = await edited();
        max(setup).focus();
        leave(setup);
        await settled(app);
        expect(max(setup).value).toBe("24");
        expect(maybe(setup, ".bar")).toBeDefined();
      });
      it("a select put back follows at once", async () => {
        const config = vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(at(3, 22))
          .mockResolvedValue(at(4, 21));
        const { app, setup, push } = await openSetup(ADMIN, { config });
        choose(find(setup, "select.house-modes"), "ignore");
        choose(find(setup, "select.house-modes"), "follow");
        await settled(app);
        await push(house({ revision: 4 }));
        expect(max(setup).value).toBe("21");
      });
    });

    describe("removed from the page", () => {
      it("reports no draft", async () => {
        const { app, reports } = await edited();
        find(app, "hm-room-page").remove();
        expect(reports).toEqual([true, false]);
      });
    });
  });

  describe("no draft", () => {
    it("no bar", async () => {
      const { setup } = await openSetup();
      expect(maybe(setup, ".bar")).toBeUndefined();
    });
  });
});

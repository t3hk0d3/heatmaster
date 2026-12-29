import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import { errorText } from "../render.ts";
import {
  apiError,
  areaView,
  fail,
  ok,
  roomView,
  stateView,
  unassignedView,
} from "../../test/builders.ts";
import type { ClientMocks } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { deepActive } from "./modal.ts";

const en = DICTIONARIES.en;

afterEach(unmountPanels);

const SPARE = "z2m:0x00124b00aabbccdd";

async function openAddRoom(client: Partial<ClientMocks> = {}) {
  const panel = await mountTestPanel({
    me: { role: "admin" },
    state: stateView({
      rooms: [roomView({ roomId: "living", name: "Living room" })],
      unassigned: [unassignedView({ valveId: SPARE, name: "Spare valve" })],
    }),
    client: {
      areas: vi.fn<ApiClient["areas"]>(() =>
        Promise.resolve(
          ok({
            areas: [
              areaView({ areaId: "garage", name: "Garage", ignored: true }),
              areaView({ areaId: "living", name: "Living room" }),
              areaView({ areaId: "pantry", name: "Pantry" }),
            ],
          }),
        ),
      ),
      ...client,
    },
  });
  find(panel.app, "hm-rooms", "button.add-room").click();
  await settled(panel.app);
  return { ...panel, dialog: find(panel.app, "hm-add-room") };
}

/** The areas that can be picked; "" is a new one. */
const offered = (dialog: HTMLElement): readonly string[] =>
  findAll(dialog, "select.area option")
    .map((option) => option as HTMLOptionElement)
    .filter((option) => !option.disabled)
    .map((option) => option.value);

async function addWorkshop(dialog: HTMLElement): Promise<void> {
  const name = find(dialog, "input.name") as HTMLInputElement;
  name.value = "Workshop";
  name.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  find(dialog, `input.valve[value="${SPARE}"]`).click();
  await settled(dialog);
  const add = find(dialog, "button.add");
  add.focus();
  add.click();
  await settled(dialog);
}

describe("hm-add-room", () => {
  describe("With a new name and a valve", () => {
    it("calls addRoom { name, valveId }", async () => {
      const { dialog, client } = await openAddRoom();
      await addWorkshop(dialog);
      expect(client.addRoom).toHaveBeenCalledWith({ name: "Workshop", valveId: SPARE });
    });

    it("closes the dialog", async () => {
      const { app, dialog } = await openAddRoom();
      await addWorkshop(dialog);
      expect(maybe(app, "hm-add-room", "dialog")).toBeUndefined();
    });
  });

  describe("With an existing area picked", () => {
    it("offers only the areas that hold no room and are not ignored", async () => {
      const { dialog } = await openAddRoom();
      expect(offered(dialog)).toEqual(["", "pantry"]);
    });

    it("shows the other areas too, under the reason why they cannot be picked", async () => {
      const { dialog } = await openAddRoom();
      const groups = findAll(dialog, "select.area optgroup").map((group) => ({
        reason: (group as HTMLOptGroupElement).label,
        names: [...group.querySelectorAll("option")].map((option) => deepText(option)),
        disabled: [...group.querySelectorAll("option")].every((option) => option.disabled),
      }));
      expect(groups).toEqual([
        { reason: en["panel.add_room.are_rooms"], names: ["Living room"], disabled: true },
        { reason: en["panel.add_room.are_ignored"], names: ["Garage"], disabled: true },
      ]);
    });

    it("says how an ignored area becomes a room", async () => {
      const { dialog } = await openAddRoom();
      expect(deepText(find(dialog, ".ignored-note"))).toBe(en["panel.add_room.ignored_note"]);
    });

    it("says nothing of ignored areas when there are none", async () => {
      const { dialog } = await openAddRoom({
        areas: vi.fn<ApiClient["areas"]>(() =>
          Promise.resolve(ok({ areas: [areaView({ areaId: "pantry", name: "Pantry" })] })),
        ),
      });
      expect(maybe(dialog, ".ignored-note")).toBeUndefined();
      expect(maybe(dialog, "select.area optgroup")).toBeUndefined();
    });

    it("calls addRoom { areaId, valveId }", async () => {
      const { dialog, client } = await openAddRoom();
      const area = find(dialog, "select.area") as HTMLSelectElement;
      area.value = "pantry";
      area.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      find(dialog, `input.valve[value="${SPARE}"]`).click();
      await settled(dialog);
      find(dialog, "button.add").click();
      await settled(dialog);
      expect(client.addRoom).toHaveBeenCalledWith({ areaId: "pantry", valveId: SPARE });
    });
  });

  describe("With valve_not_unassigned", () => {
    it("shows the error and keeps the dialog open", async () => {
      const refusal = fail("valve_not_unassigned", { valveId: SPARE });
      const { app, dialog } = await openAddRoom({
        addRoom: vi.fn<ApiClient["addRoom"]>(() => Promise.resolve(refusal)),
      });
      await addWorkshop(dialog);
      expect(find(app, "hm-add-room", "dialog")).toBeDefined();
      expect(deepText(find(dialog, ".error"))).toBe(
        errorText(apiError("valve_not_unassigned", { valveId: SPARE }), translator("en")),
      );
      expect(maybe(app, ".toast")).toBeUndefined();
    });
  });

  describe("With the HA link down (Review Focus 5)", () => {
    it("shows the link-down text when adding answers ha_link_missing", async () => {
      const { dialog } = await openAddRoom({
        addRoom: vi.fn<ApiClient["addRoom"]>(() => Promise.resolve(fail("ha_link_missing"))),
      });
      await addWorkshop(dialog);
      expect(deepText(find(dialog, ".error"))).toBe(en["panel.add_room.link_down"]);
    });

    it("shows the link-down text when the areas cannot be listed", async () => {
      const { dialog } = await openAddRoom({
        areas: vi.fn<ApiClient["areas"]>(() => Promise.resolve(fail("ha_link_missing"))),
      });
      expect(deepText(find(dialog, ".link-down"))).toBe(en["panel.add_room.link_down"]);
    });
  });

  describe("With an area created and the valve not moved", () => {
    it("retries with the created area, not a second new one", async () => {
      const addRoom = vi
        .fn<ApiClient["addRoom"]>()
        .mockResolvedValueOnce(fail("ha_write_failed", { code: "timeout", areaId: "workshop" }))
        .mockResolvedValue(ok(undefined));
      const { dialog, client } = await openAddRoom({ addRoom });
      await addWorkshop(dialog);
      find(dialog, "button.add").click();
      await settled(dialog);
      expect(client.addRoom).toHaveBeenLastCalledWith({ areaId: "workshop", valveId: SPARE });
    });
    it("keeps a name typed while the call ran", async () => {
      const answer = Promise.withResolvers<Result<never>>();
      const { dialog } = await openAddRoom({ addRoom: vi.fn(() => answer.promise) });
      await addWorkshop(dialog);
      const name = () => find(dialog, "input.name") as HTMLInputElement;
      name().value = "Attic";
      name().dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      answer.resolve(fail("ha_write_failed", { code: "timeout", areaId: "workshop" }));
      await settled(dialog);
      expect(name().value).toBe("Attic");
    });
  });

  describe("With no answer to the call", () => {
    const none = { addRoom: vi.fn<ApiClient["addRoom"]>(() => Promise.resolve(fail("network"))) };

    it("reads the areas again, and picks the one that was made", async () => {
      const { dialog, client } = await openAddRoom(none);
      client.areas.mockResolvedValue(
        ok({ areas: [areaView({ areaId: "workshop", name: "Workshop" })] }),
      );
      await addWorkshop(dialog);
      expect(client.areas).toHaveBeenCalledTimes(2);
      expect(offered(dialog)).toEqual(["", "workshop"]);
      expect((find(dialog, "select.area") as HTMLSelectElement).value).toBe("workshop");
      find(dialog, "button.add").click();
      await settled(dialog);
      expect(client.addRoom).toHaveBeenLastCalledWith({ areaId: "workshop", valveId: SPARE });
    });
    it("keeps the areas and the typed name when they cannot be read again", async () => {
      const { dialog, client } = await openAddRoom(none);
      client.areas.mockResolvedValue(fail("network"));
      await addWorkshop(dialog);
      expect(offered(dialog)).toEqual(["", "pantry"]);
      expect((find(dialog, "input.name") as HTMLInputElement).value).toBe("Workshop");
      expect(findAll(dialog, "[role=alert]")).toHaveLength(1);
    });
    it("reads them again when a second try is refused, as the area may be there by then", async () => {
      const addRoom = vi
        .fn<ApiClient["addRoom"]>()
        .mockResolvedValueOnce(fail("network"))
        .mockResolvedValue(fail("ha_write_failed", { code: "invalid_info" }));
      const { dialog, client } = await openAddRoom({ addRoom });
      await addWorkshop(dialog);
      find(dialog, "button.add").click();
      await settled(dialog);
      expect(client.areas).toHaveBeenCalledTimes(3);
    });
  });

  describe("With a name that Home Assistant refuses", () => {
    const refuse = {
      addRoom: vi.fn<ApiClient["addRoom"]>(() =>
        Promise.resolve(fail("ha_write_failed", { code: "invalid_info" })),
      ),
    };
    const said = (dialog: HTMLElement) => deepText(find(dialog, ".error"));
    const picked = (dialog: HTMLElement) =>
      (find(dialog, "select.area") as HTMLSelectElement).value;

    it("picks the area that has the name already, and says so", async () => {
      const { dialog, client } = await openAddRoom(refuse);
      client.areas.mockResolvedValue(
        ok({ areas: [areaView({ areaId: "workshop", name: "work shop" })] }),
      );
      await addWorkshop(dialog);
      expect(picked(dialog)).toBe("workshop");
      expect(said(dialog)).toBe(en["panel.add_room.area_exists"]);
    });
    it("says what may be wrong with the name while no such area is offered", async () => {
      const { dialog } = await openAddRoom(refuse);
      await addWorkshop(dialog);
      expect(picked(dialog)).toBe("");
      expect(said(dialog)).toBe(en["panel.add_room.name_refused"]);
      const area = find(dialog, "select.area") as HTMLSelectElement;
      area.value = "pantry";
      area.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await settled(dialog);
      expect(said(dialog)).toBe(en["panel.add_room.name_refused"]);
    });
    it("keeps another name typed while the call ran", async () => {
      const answer = Promise.withResolvers<Result<never>>();
      const { dialog, client } = await openAddRoom({ addRoom: vi.fn(() => answer.promise) });
      client.areas.mockResolvedValue(
        ok({ areas: [areaView({ areaId: "workshop", name: "Workshop" })] }),
      );
      await addWorkshop(dialog);
      const name = () => find(dialog, "input.name") as HTMLInputElement;
      name().value = "Attic";
      name().dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      answer.resolve(fail("ha_write_failed", { code: "invalid_info" }));
      await settled(dialog);
      expect(name().value).toBe("Attic");
      expect(picked(dialog)).toBe("");
    });
    it("shows a refusal to move the valve as such", async () => {
      const refusal = fail("ha_write_failed", { code: "invalid_info", areaId: "workshop" });
      const { dialog } = await openAddRoom({ addRoom: vi.fn(() => Promise.resolve(refusal)) });
      await addWorkshop(dialog);
      expect(said(dialog)).toBe(
        errorText(apiError("ha_write_failed", { code: "invalid_info" }), translator("en")),
      );
    });
  });

  describe("While the call runs, and after a refusal", () => {
    it("keeps the focus in the dialog", async () => {
      const answer = Promise.withResolvers<Result<never>>();
      const { dialog } = await openAddRoom({ addRoom: vi.fn(() => answer.promise) });
      await addWorkshop(dialog);
      expect(deepActive(document)).toBe(find(dialog, "h2"));
      answer.resolve(fail("valve_not_unassigned", { valveId: SPARE }));
      await settled(dialog);
      expect(deepActive(document)).toBe(find(dialog, "h2"));
    });
  });

  describe("With the chosen valve no longer outside a room", () => {
    it("cannot be added", async () => {
      const { app, dialog, push } = await openAddRoom({
        addRoom: vi.fn<ApiClient["addRoom"]>(() => Promise.resolve(fail("network"))),
      });
      await addWorkshop(dialog);
      const add = () => find(dialog, "button.add") as HTMLButtonElement;
      expect(add().disabled).toBe(false);
      add().focus();
      await push(stateView({ rooms: [roomView({ roomId: "living", name: "Living room" })] }));
      expect(add().disabled).toBe(true);
      expect(maybe(app, "hm-add-room", "dialog")).toBeDefined();
      expect(deepActive(document)).toBe(find(dialog, "h2"));
    });
  });
});

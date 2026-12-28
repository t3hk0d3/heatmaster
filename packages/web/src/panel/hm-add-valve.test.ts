import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import { configView, fail, ok, roomView, stateView, unassignedView } from "../../test/builders.ts";
import { find, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { deepActive } from "./modal.ts";

afterEach(unmountPanels);

const SPARE = "z2m:0x00124b00aabbccdd";

async function openAddValve() {
  const panel = await mountTestPanel({
    me: { role: "admin" },
    hash: "#/rooms/living",
    state: stateView({
      rooms: [roomView({ roomId: "living", name: "Living room" })],
      unassigned: [unassignedView({ valveId: SPARE, name: "Spare valve" })],
    }),
    client: { config: vi.fn<ApiClient["config"]>(() => Promise.resolve(ok(configView()))) },
  });
  find(panel.app, "hm-room-page", "hm-room-setup", "button.add-valve").click();
  await settled(panel.app);
  return { ...panel, dialog: find(panel.app, "hm-add-valve") };
}

describe("hm-add-valve", () => {
  describe("With an unassigned valve chosen", () => {
    it("calls addValve with the room id", async () => {
      const { dialog, client } = await openAddValve();
      find(dialog, `input.valve[value="${SPARE}"]`).click();
      await settled(dialog);
      find(dialog, "button.add").click();
      await settled(dialog);
      expect(client.addValve).toHaveBeenCalledWith("living", SPARE);
    });

    it("closes the dialog", async () => {
      const { app, dialog } = await openAddValve();
      find(dialog, `input.valve[value="${SPARE}"]`).click();
      await settled(dialog);
      find(dialog, "button.add").click();
      await settled(dialog);
      expect(maybe(app, "hm-add-valve", "dialog")).toBeUndefined();
    });
  });

  describe("While the call runs, and after a refusal", () => {
    it("keeps the focus in the dialog", async () => {
      const answer = Promise.withResolvers<Result<never>>();
      const { dialog, client } = await openAddValve();
      client.addValve.mockReturnValue(answer.promise);
      find(dialog, `input.valve[value="${SPARE}"]`).click();
      await settled(dialog);
      const add = find(dialog, "button.add");
      add.focus();
      add.click();
      await settled(dialog);
      expect(deepActive(document)).toBe(find(dialog, "h2"));
      answer.resolve(fail("valve_not_unassigned", { valveId: SPARE }));
      await settled(dialog);
      expect(deepActive(document)).toBe(find(dialog, "h2"));
    });
  });

  describe("With the chosen valve no longer outside a room", () => {
    it("cannot be added", async () => {
      const { dialog, push } = await openAddValve();
      find(dialog, `input.valve[value="${SPARE}"]`).click();
      await settled(dialog);
      const add = () => find(dialog, "button.add") as HTMLButtonElement;
      expect(add().disabled).toBe(false);
      add().focus();
      await push(stateView({ rooms: [roomView({ roomId: "living", name: "Living room" })] }));
      expect(add().disabled).toBe(true);
      expect(deepActive(document)).toBe(find(dialog, "h2"));
    });
  });
});

import type { StateView } from "@heatmaster/core";
import { LitElement, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import { configView, ok, roomView, stateView, unassignedView } from "../../test/builders.ts";
import { find, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { Modal, deepActive } from "./modal.ts";

/** A page with a title, an opener and one dialog, whose answers to the module a test sets. */
class HmTestModal extends LitElement {
  static override properties = { open: { attribute: false }, hasOpener: { attribute: false } };
  declare open: boolean;
  declare hasOpener: boolean;
  busy = false;
  changed = false;
  readonly modal = new Modal(this, {
    busy: () => this.busy,
    changed: () => this.changed,
    close: () => {
      this.open = false;
    },
  });
  constructor() {
    super();
    this.open = false;
    this.hasOpener = true;
  }
  override render(): TemplateResult {
    return html`<h2 class="page" data-page-title tabindex="-1">Page</h2>
      ${this.hasOpener ? html`<button class="opener">Open</button>` : nothing}
      ${
        this.open
          ? html`<dialog>
              <div class="sheet">
                <h2 class="title" tabindex="-1">Title</h2>
                <button class="inside">Inside</button>
              </div>
            </dialog>`
          : nothing
      }`;
  }
}
customElements.define("hm-test-modal", HmTestModal);

afterEach(unmountPanels);

async function opened(answers: Readonly<{ busy?: boolean; changed?: boolean }> = {}) {
  const host = new HmTestModal();
  host.busy = answers.busy ?? false;
  host.changed = answers.changed ?? false;
  document.body.append(host);
  await settled(host);
  find(host, ".opener").focus();
  host.open = true;
  await settled(host);
  const dialog = find(host, "dialog") as HTMLDialogElement;
  const press = async (event: Event, on: HTMLElement = dialog): Promise<void> => {
    on.dispatchEvent(event);
    await settled(host);
  };
  const click = (): Event => new MouseEvent("click", { bubbles: true, composed: true });
  const escape = (): KeyboardEvent =>
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  return { host, dialog, press, click, escape };
}

describe("modal", () => {
  describe("open", () => {
    it("the dialog is modal and focus is on its first control or title", async () => {
      const { host, dialog } = await opened();
      // The focus trap itself is the browser's, checked in the browser pass.
      expect(dialog.open).toBe(true);
      expect(deepActive(document)).toBe(find(host, ".title"));
    });
  });

  describe("Escape", () => {
    describe("No call in flight", () => {
      it("closes it", async () => {
        const { host, press, escape } = await opened({ changed: true });
        await press(escape());
        expect(maybe(host, "dialog")).toBeUndefined();
      });
      it("closes it by the browser's close request (cancel) as well", async () => {
        const { host, press } = await opened();
        await press(new Event("cancel", { cancelable: true }));
        expect(maybe(host, "dialog")).toBeUndefined();
      });
    });
    describe("Call in flight", () => {
      it("stays open", async () => {
        const { host, dialog, press, escape } = await opened({ busy: true });
        const key = escape();
        await press(key);
        const cancel = new Event("cancel", { cancelable: true });
        await press(cancel);
        expect(key.defaultPrevented && cancel.defaultPrevented).toBe(true);
        expect(maybe(host, "dialog")).toBe(dialog);
      });
      it("opens again when the browser closes it without asking", async () => {
        const { dialog, host } = await opened({ busy: true });
        dialog.close();
        await settled(host);
        expect(dialog.open).toBe(true);
      });
    });
  });

  describe("tap outside", () => {
    describe("Unchanged", () => {
      it("closes it", async () => {
        const { host, press, click } = await opened();
        await press(click());
        expect(maybe(host, "dialog")).toBeUndefined();
      });
    });
    describe("Changed", () => {
      it("stays open", async () => {
        const { host, press, click } = await opened({ changed: true });
        await press(click());
        expect(maybe(host, "dialog")).toBeDefined();
      });
    });
    describe("Call in flight", () => {
      it("stays open", async () => {
        const { host, press, click } = await opened({ busy: true });
        await press(click());
        expect(maybe(host, "dialog")).toBeDefined();
      });
    });
    describe("Tap inside, or a drag from inside that ends outside", () => {
      it("stays open", async () => {
        const { host, press, click } = await opened();
        await press(click(), find(host, ".inside"));
        await press(new Event("pointerdown", { bubbles: true }), find(host, ".inside"));
        await press(click());
        expect(maybe(host, "dialog")).toBeDefined();
      });
    });
  });

  describe("close, however caused", () => {
    it("focus returns to the control that opened it", async () => {
      const { host } = await opened();
      host.open = false;
      await settled(host);
      expect(deepActive(document)).toBe(find(host, ".opener"));
    });
    it("or to the page title when that is gone", async () => {
      const { host } = await opened();
      host.hasOpener = false;
      host.open = false;
      await settled(host);
      expect(deepActive(document)).toBe(find(host, ".page"));
    });
  });

  describe("used by", () => {
    const state: StateView = stateView({
      rooms: [roomView({ roomId: "living", name: "Living room" })],
      unassigned: [unassignedView()],
    });
    const config = vi.fn<ApiClient["config"]>(() =>
      Promise.resolve(ok(configView({ config: { rooms: { living: {} } } }))),
    );
    const dialogs: readonly (readonly [string, string, readonly string[], readonly string[]])[] = [
      [
        "the quick change",
        "",
        ["hm-rooms", "hm-room-card", "button.temperature"],
        ["hm-quick-change"],
      ],
      ["Add room", "", ["hm-rooms", "button.add-room"], ["hm-add-room"]],
      [
        "Add valve",
        "#/rooms/living",
        ["hm-room-page", "hm-room-setup", "button.add-valve"],
        ["hm-add-valve"],
      ],
      [
        "the entity picker",
        "#/rooms/living",
        ["hm-room-page", "hm-room-setup", "hm-room-sensors", "button.add"],
        ["hm-room-page", "hm-room-setup", "hm-entity-picker"],
      ],
      [
        "the YAML editor",
        "",
        ["hm-header", "hm-admin-menu", "button.editor"],
        ["hm-header", "hm-admin-menu", "hm-yaml-editor"],
      ],
    ];
    it.each(dialogs)("%s: modal, closed by Escape, focus back", async (name, hash, from, at) => {
      const { app } = await mountTestPanel({
        me: { role: "admin" },
        state,
        hash,
        client: { config },
      });
      const gear = maybe(app, "hm-header", "hm-admin-menu", ".gear");
      if (name === "the YAML editor") {
        gear?.click();
        await settled(app);
      }
      const opener = find(app, ...from);
      opener.focus();
      opener.click();
      await settled(app);
      const dialog = find(app, ...at, "dialog") as HTMLDialogElement;
      expect(dialog.open).toBe(true);
      expect(dialog.getAttribute("aria-label") ?? dialog.getAttribute("aria-labelledby")).not.toBe(
        null,
      );
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await settled(app);
      expect(maybe(app, ...at, "dialog")).toBeUndefined();
      expect(deepActive(document)).toBe(name === "the YAML editor" ? gear : opener);
    });
  });
});

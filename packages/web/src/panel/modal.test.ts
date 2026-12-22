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

  describe("its element taken out of the page", () => {
    it("the focus goes to the title of the page that follows", async () => {
      const { host } = await opened();
      const next = new HmTestModal();
      document.body.append(next);
      await settled(next);
      host.remove();
      await new Promise((resolve) => setTimeout(resolve));
      expect(deepActive(document)).toBe(find(next, ".page"));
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

    const type = (selector: string, value: string) => (dialog: HTMLElement) => {
      const field = find(dialog, selector) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    };
    const press = (selector: string) => (dialog: HTMLElement) => {
      find(dialog, selector).click();
    };
    /** Each dialog's opener, a change in it, and what starts its call (the picker makes none). */
    const guards: Readonly<
      Record<
        string,
        Readonly<{
          changes: readonly ((dialog: HTMLElement) => void)[];
          call?: (dialog: HTMLElement) => void;
        }>
      >
    > = {
      "the quick change": { changes: [press(".raise")], call: press("button.save") },
      "Add room": {
        changes: [type("input.name", "Pantry"), press("input.valve")],
        call: press("button.add"),
      },
      "Add valve": { changes: [press("input.valve")], call: press("button.add") },
      "the entity picker": { changes: [type("input", "book")] },
      "the YAML editor": {
        changes: [type("textarea", "version: 1")],
        call: press("button.preview"),
      },
    };
    const never = () => new Promise<never>(() => undefined);
    const openDialog = async (
      name: string,
      hash: string,
      from: readonly string[],
      at: readonly string[],
    ) => {
      const { app } = await mountTestPanel({
        me: { role: "admin" },
        state,
        hash,
        client: {
          config,
          override: vi.fn(never),
          addRoom: vi.fn(never),
          addValve: vi.fn(never),
          preview: vi.fn(never),
        },
      });
      if (name === "the YAML editor") {
        find(app, "hm-header", "hm-admin-menu", ".gear").click();
        await settled(app);
      }
      find(app, ...from).click();
      await settled(app);
      const dialog = (): HTMLElement | undefined => maybe(app, ...at, "dialog");
      return { app, dialog, owner: find(app, ...at) };
    };

    it.each(dialogs)("%s: a tap outside closes it only unchanged", async (name, hash, from, at) => {
      const { app, dialog, owner } = await openDialog(name, hash, from, at);
      dialog()?.click();
      await settled(app);
      expect(dialog()).toBeUndefined();
      unmountPanels();
      const again = await openDialog(name, hash, from, at);
      expect(again.owner).not.toBe(owner);
      for (const change of guards[name]?.changes ?? []) {
        change(again.owner);
        await settled(again.app);
      }
      again.dialog()?.click();
      await settled(again.app);
      expect(again.dialog()).toBeDefined();
    });

    it.each(dialogs.filter(([name]) => guards[name]?.call !== undefined))(
      "%s: a call in flight keeps it open",
      async (name, hash, from, at) => {
        const { app, dialog, owner } = await openDialog(name, hash, from, at);
        for (const act of [...(guards[name]?.changes ?? []), guards[name]?.call]) {
          act?.(owner);
          await settled(app);
        }
        expect((find(owner, "button.close") as HTMLButtonElement).disabled).toBe(true);
        // The dialog itself does not ask: hm-app would refuse as well, and the editor would question.
        const asked = vi.fn();
        for (const event of ["hm-close-quick-change", "hm-close-dialog", "hm-confirm"] as const) {
          app.addEventListener(event, asked);
        }
        dialog()?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        await settled(app);
        expect(asked).not.toHaveBeenCalled();
        expect(dialog()).toBeDefined();
      },
    );
  });
});

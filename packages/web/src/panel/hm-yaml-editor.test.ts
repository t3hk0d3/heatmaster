import type { ApplyRequest, PlanView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import type { Result } from "../api.ts";
import { apiError, configView, fail, ok, planView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import "./hm-yaml-editor.ts";
import type { Done } from "./panel-events.ts";

const en = DICTIONARIES.en;

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
});

/** An open editor whose requests are answered as the store would: config at revision 3. */
async function setup(
  configState: "ok" | "unreadable" = "ok",
  options: Readonly<{ holdPreviews?: boolean; refusal?: Result<PlanView> }> = {},
) {
  const previews: ApplyRequest[] = [];
  /** The answers of previews held back, to be given later. */
  const held: Done<PlanView>[] = [];
  const applies: ApplyRequest[] = [];
  const onLoad = (event: Event): void => {
    (event as HTMLElementEventMap["hm-load-config"]).detail.done(
      ok(configView({ revision: 3, yaml: "version: 1\n" })),
    );
  };
  const onPreview = (event: Event): void => {
    const { detail } = event as HTMLElementEventMap["hm-preview-config"];
    previews.push(detail.request);
    if (options.holdPreviews === true) held.push(detail.done);
    else detail.done(ok(planView({ revision: 3 })));
  };
  const onApply = (event: Event): void => {
    const { detail } = event as HTMLElementEventMap["hm-apply-config"];
    applies.push(detail.request);
    detail.done(options.refusal ?? ok(planView({ applied: true, revision: 4 })));
  };
  document.addEventListener("hm-load-config", onLoad);
  document.addEventListener("hm-preview-config", onPreview);
  document.addEventListener("hm-apply-config", onApply);
  const cleanup = (): void => {
    document.removeEventListener("hm-load-config", onLoad);
    document.removeEventListener("hm-preview-config", onPreview);
    document.removeEventListener("hm-apply-config", onApply);
  };
  cleanups.push(cleanup);

  const editor = document.createElement("hm-yaml-editor");
  editor.language = "en";
  editor.revision = 3;
  editor.configState = configState;
  document.body.append(editor);
  editor.open = true;
  await settled(editor);

  const type = async (text: string): Promise<void> => {
    const area = find(editor, "textarea") as HTMLTextAreaElement;
    area.value = text;
    area.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await settled(editor);
  };
  const press = async (action: "preview" | "apply"): Promise<void> => {
    find(editor, `button.${action}`).click();
    await settled(editor);
  };
  return { editor, previews, applies, held, type, press, cleanup };
}

describe("hm-yaml-editor", () => {
  describe("Preview and Apply", () => {
    it("behaves as the classic editor: preview", async () => {
      const { editor, previews, type, press } = await setup();
      expect((find(editor, "textarea") as HTMLTextAreaElement).value).toBe("version: 1\n");
      await type("version: 2\n");
      expect((find(editor, "button.apply") as HTMLButtonElement).disabled).toBe(true);
      await press("preview");
      expect(previews).toEqual([
        { yaml: "version: 2\n", expectedRevision: 3, overwriteUnreadable: false },
      ]);
      expect(deepText(find(editor, ".plan"))).toContain(en["plan.title"]);
      expect((find(editor, "button.apply") as HTMLButtonElement).disabled).toBe(false);
    });

    it("behaves as the classic editor: apply with expectedRevision", async () => {
      const { editor, applies, type, press } = await setup();
      await type("version: 2\n");
      await press("preview");
      await press("apply");
      expect(applies).toEqual([
        { yaml: "version: 2\n", expectedRevision: 3, overwriteUnreadable: false },
      ]);
      expect(deepText(find(editor, ".notice"))).toBe(
        en["editor.applied"].replace("{revision}", "4"),
      );
    });

    it("behaves as the classic editor: overwrite-unreadable", async () => {
      const readable = await setup("ok");
      expect(maybe(readable.editor, "input.overwrite")).toBeUndefined();
      readable.editor.remove();
      readable.cleanup();

      const { editor, previews, press } = await setup("unreadable");
      const box = find(editor, "input.overwrite") as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await settled(editor);
      await press("preview");
      expect(previews.at(-1)?.overwriteUnreadable).toBe(true);
    });
  });

  describe("An answer to an earlier opening", () => {
    it("is dropped", async () => {
      const { editor, held, type, press } = await setup("ok", { holdPreviews: true });
      await type("version: 2\n");
      await press("preview");
      editor.open = false;
      await settled(editor);
      editor.open = true;
      await settled(editor);
      // The same text again: only the opening tells the old answer from a new one.
      await type("version: 2\n");
      held[0]?.(ok(planView({ revision: 3 })));
      await settled(editor);
      expect(maybe(editor, ".plan")).toBeUndefined();
    });
  });

  describe("Apply's refusal kept in the store", () => {
    it("is shown in the dialog", async () => {
      const { editor } = await setup();
      editor.applyError = apiError("revision_conflict");
      await settled(editor);
      expect(deepText(find(editor, ".error"))).toBe(en["error.revision_conflict"]);
    });

    it("says of one without an answer that it may still arrive, and not of a later Preview", async () => {
      const { editor, type, held, press } = await setup("ok", { holdPreviews: true });
      const mayArrive = `${en["error.network"]} ${en["error.may_arrive"]}`;
      editor.applyError = apiError("network");
      await settled(editor);
      expect(deepText(find(editor, ".error"))).toBe(mayArrive);
      await type("version: 1\nrooms: []\n");
      await press("preview");
      held[0]?.(fail("network"));
      await settled(editor);
      expect(deepText(find(editor, ".error"))).toBe(en["error.network"]);
    });

    it("goes with the store's, and the typed text stays", async () => {
      const refusal = fail("admin_only", { code: "role_unchecked" });
      const { editor, type, press } = await setup("ok", { refusal });
      await type("version: 1\nrooms: []\n");
      await press("preview");
      editor.applyError = refusal.ok ? undefined : refusal.error;
      await press("apply");
      expect(deepText(find(editor, ".error"))).toBe(en["error.admin_only.role_unchecked"]);
      editor.applyError = undefined;
      await settled(editor);
      expect(maybe(editor, ".error")).toBeUndefined();
      expect((find(editor, "textarea") as HTMLTextAreaElement).value).toContain("rooms: []");
    });

    it("is cleared when the dialog opens", async () => {
      const dismissed: string[] = [];
      const listener = (event: Event): void => {
        dismissed.push((event as HTMLElementEventMap["hm-dismiss-error"]).detail.key);
      };
      document.addEventListener("hm-dismiss-error", listener);
      cleanups.push(() => {
        document.removeEventListener("hm-dismiss-error", listener);
      });
      await setup();
      expect(dismissed).toEqual(["config_apply"]);
    });
  });

  describe("Close, Reload or Escape", () => {
    /** The editor with its questions answered `yes` or not, as `hm-app` would. */
    const asked = async (yes: boolean) => {
      const questions: string[] = [];
      const closed = vi.fn();
      const onConfirm = (event: Event): void => {
        const { question, confirmed } = (event as HTMLElementEventMap["hm-confirm"]).detail;
        questions.push(question);
        if (yes) confirmed();
      };
      const context = await setup();
      document.addEventListener("hm-confirm", onConfirm);
      document.addEventListener("hm-close-editor", closed);
      cleanups.push(() => {
        document.removeEventListener("hm-confirm", onConfirm);
        document.removeEventListener("hm-close-editor", closed);
      });
      const { editor } = context;
      const ways = {
        close: () => {
          find(editor, "button.close").click();
        },
        escape: () => {
          find(editor, "dialog").dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
          );
        },
        reload: () => {
          find(editor, "button.reload").click();
        },
      };
      const act = async (way: keyof typeof ways): Promise<void> => {
        ways[way]();
        await settled(editor);
      };
      const text = (): string => (find(editor, "textarea") as HTMLTextAreaElement).value;
      return { ...context, questions, closed, act, text };
    };

    describe("Text changed and not applied", () => {
      it("asks first; declined keeps the text", async () => {
        const { type, act, questions, closed, text } = await asked(false);
        await type("version: 2\n");
        for (const way of ["close", "escape", "reload"] as const) await act(way);
        expect(questions).toEqual(Array(3).fill(en["panel.editor.discard_question"]));
        expect(closed).not.toHaveBeenCalled();
        expect(text()).toBe("version: 2\n");
      });
      it("agreed: acts", async () => {
        const { type, act, closed, text } = await asked(true);
        await type("version: 2\n");
        await act("reload");
        expect(text()).toBe("version: 1\n");
        await type("version: 2\n");
        await act("close");
        expect(closed).toHaveBeenCalledOnce();
      });
    });

    describe("Text unchanged", () => {
      it("acts at once", async () => {
        const { act, questions, closed } = await asked(false);
        await act("reload");
        await act("close");
        await act("escape");
        expect(questions).toEqual([]);
        expect(closed).toHaveBeenCalledTimes(2);
      });
    });
  });
});

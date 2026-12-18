import type { ApplyRequest, PlanView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { apiError, configView, ok, planView } from "../../test/builders.ts";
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
  options: Readonly<{ holdPreviews?: boolean }> = {},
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
    detail.done(ok(planView({ applied: true, revision: 4 })));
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
});

import type { ApiError, ConfigView, PlanView, StateView } from "@heatmaster/core";
import type { ApiClient, Result } from "./api.ts";
import {
  applied,
  edited,
  loadFailed,
  loaded,
  overwriteToggled,
  previewed,
  refused,
  request,
  serverRevision,
} from "./editor.ts";
import type { EditorState } from "./editor.ts";
import type { ConnectionStatus } from "./events.ts";
import { fromLocalField } from "./house-time.ts";
import { LANGUAGE_KEY, isLanguage, pickLanguage, translator } from "./i18n.ts";
import type { Language } from "./i18n.ts";
import {
  renderConfigUnreadable,
  renderEditorControls,
  renderError,
  renderHaChanges,
  renderHeader,
  renderHeatSources,
  renderHouse,
  renderOtherValves,
  renderPending,
  renderPlan,
  renderProblems,
  renderRooms,
  renderUnused,
  renderUpgrade,
  outputStateText,
} from "./render.ts";
import type { VacationDraft } from "./render.ts";

export type AppDeps = Readonly<{
  client: ApiClient;
  connect(
    handlers: Readonly<{
      onState(state: StateView): void;
      onStatus(status: ConnectionStatus): void;
    }>,
  ): Readonly<{ close(): void }>;
  storage: Pick<Storage, "getItem" | "setItem">;
  browserLanguages: readonly string[];
  confirm(text: string): boolean;
}>;

const NO_CONFIG: ConfigView = { revision: 0, config: {}, yaml: "" };

function readStored(storage: AppDeps["storage"]): string | null {
  try {
    return storage.getItem(LANGUAGE_KEY);
  } catch {
    return null;
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  created.className = className;
  return created;
}

export function mount(root: HTMLElement, deps: AppDeps): Readonly<{ stop(): void }> {
  const { client } = deps;
  const document = root.ownerDocument;

  let language: Language = pickLanguage(readStored(deps.storage), deps.browserLanguages);
  let state: StateView | undefined;
  let status: ConnectionStatus = "connecting";
  let editor: EditorState = loaded(NO_CONFIG);
  let configLoaded = false;
  let reloading = false;
  let busy = false;
  let stopped = false;
  /** A function, so that the compiler does not take `stopped` as unchanged across an await. */
  const halted = (): boolean => stopped;
  let offerEmpty = false;
  let actionError: ApiError | undefined;
  /** The vacation fields as typed, kept while state messages redraw the header. */
  let vacationDraft: VacationDraft | undefined;
  /** The failure of the first state read. A state message proves it is over, so it clears it. */
  let startError: ApiError | undefined;
  /** The config read failed for a reason that passes (starting, no network): read it again. */
  let retryConfig = false;

  const headerBox = element(document, "div", "header-box");
  const noticeBox = element(document, "div", "notice-box");
  const houseBox = element(document, "div", "house-box");
  const heatBox = element(document, "div", "heat-box");
  const roomsBox = element(document, "div", "rooms-box");
  const pendingBox = element(document, "div", "pending-box");
  const unusedBox = element(document, "div", "unused-box");
  const haChangesBox = element(document, "div", "ha-changes-box");
  const upgradeBox = element(document, "div", "upgrade-box");
  const othersBox = element(document, "div", "others-box");
  const problemsBox = element(document, "div", "problems-box");
  const editorSection = element(document, "section", "editor");
  const editorTitle = document.createElement("h2");
  const textarea = document.createElement("textarea");
  textarea.spellcheck = false;
  textarea.rows = 24;
  const controlsBox = element(document, "div", "controls-box");
  const planBox = element(document, "div", "plan-box");
  const editorErrorBox = element(document, "div", "editor-error-box");
  editorSection.append(editorTitle, textarea, controlsBox, planBox, editorErrorBox);
  const main = document.createElement("main");
  main.append(
    noticeBox,
    houseBox,
    heatBox,
    upgradeBox,
    roomsBox,
    pendingBox,
    unusedBox,
    haChangesBox,
    othersBox,
    problemsBox,
    editorSection,
  );
  root.replaceChildren(headerBox, main);

  function render(): void {
    const t = translator(language);
    document.documentElement.lang = language;
    placeHeader(renderHeader(state, status, language, t, Date.now(), vacationDraft, busy));
    noticeBox.replaceChildren(
      ...(state === undefined ? [renderPlaceholder(t("app.loading"))] : []),
      ...(startError === undefined ? [] : [renderError(startError, t)]),
      ...(actionError === undefined ? [] : [renderError(actionError, t)]),
    );
    if (state === undefined) {
      houseBox.replaceChildren();
      heatBox.replaceChildren();
      roomsBox.replaceChildren();
      pendingBox.replaceChildren();
      unusedBox.replaceChildren();
      haChangesBox.replaceChildren();
      upgradeBox.replaceChildren();
      othersBox.replaceChildren();
      problemsBox.replaceChildren();
    } else {
      houseBox.replaceChildren(renderConfigUnreadable(state, t), renderHouse(state, t));
      heatBox.replaceChildren(renderHeatSources(state, t, language));
      upgradeBox.replaceChildren(renderUpgrade(state, t));
      roomsBox.replaceChildren(renderRooms(state, language, t));
      pendingBox.replaceChildren(renderPending(state, t));
      unusedBox.replaceChildren(renderUnused(state, t));
      haChangesBox.replaceChildren(renderHaChanges(state, language, t));
      othersBox.replaceChildren(renderOtherValves(state, t));
      problemsBox.replaceChildren(renderProblems(state, t, offerEmpty));
    }
    editorTitle.textContent = t("editor.title");
    textarea.setAttribute("aria-label", t("editor.title"));
    if (textarea.value !== editor.text) textarea.value = editor.text;
    controlsBox.replaceChildren(renderEditorControls(editor, state, busy, t));
    planBox.replaceChildren(...(editor.plan === undefined ? [] : [renderPlan(editor.plan, t)]));
    editorErrorBox.replaceChildren(
      ...(editor.error === undefined ? [] : [renderError(editor.error, t)]),
    );
    if (busy) {
      for (const control of root.querySelectorAll("button, input")) {
        if (control instanceof HTMLElement && control.dataset.action !== "language") {
          control.setAttribute("disabled", "");
        }
      }
    }
  }

  /**
   * Puts the new header in place. While a vacation field has focus its control is kept, the rest
   * of the header replaced around it: a `datetime-local` field's half-typed value is not in its
   * `value`, so a redraw would lose it, and the focus with it.
   */
  function placeHeader(next: HTMLElement): void {
    const current = headerBox.firstElementChild;
    const kept = current?.querySelector(".vacation");
    const fresh = next.querySelector(".vacation");
    const focused = document.activeElement;
    if (
      current == null ||
      kept == null ||
      fresh === null ||
      !(focused instanceof HTMLInputElement) ||
      !kept.contains(focused)
    ) {
      headerBox.replaceChildren(next);
      return;
    }
    // The kept control's buttons and fields take the new control's state (busy, labels aside).
    const freshControls = fresh.querySelectorAll("button, input");
    kept.querySelectorAll("button, input").forEach((control, index) => {
      const disabled = freshControls[index]?.hasAttribute("disabled") ?? false;
      control.toggleAttribute("disabled", disabled);
    });
    const children = [...next.children];
    const at = children.indexOf(fresh);
    for (const child of [...current.children]) if (child !== kept) child.remove();
    kept.before(...children.slice(0, at));
    kept.after(...children.slice(at + 1));
  }

  function renderPlaceholder(text: string): HTMLElement {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    return paragraph;
  }

  async function loadConfig(): Promise<void> {
    if (reloading) return;
    reloading = true;
    const result = await client.config();
    reloading = false;
    if (halted()) return;
    // Text typed while the read was in flight is the user's; the read only flags the difference.
    if (editor.dirty) editor = result.ok ? { ...editor, serverChanged: true } : editor;
    else editor = result.ok ? loaded(result.value) : loadFailed(state?.revision ?? 0, result.error);
    configLoaded = true;
    retryConfig =
      !result.ok &&
      (result.error.code === "not_ready" ||
        result.error.code === "network" ||
        result.error.code.startsWith("http_"));
    render();
  }

  /** Runs one request at a time; the action buttons stay disabled while it runs. */
  async function run<T>(call: () => Promise<Result<T>>): Promise<Result<T> | undefined> {
    if (busy || halted()) return undefined;
    busy = true;
    render();
    try {
      return await call();
    } finally {
      busy = false;
      if (!halted()) render();
    }
  }

  /** After a hold call a stale `holdWrites` in the editor must not undo the button unnoticed. */
  async function afterHold(): Promise<void> {
    if (editor.dirty) {
      editor = { ...editor, serverChanged: true };
      render();
    } else {
      await loadConfig();
    }
  }

  function report(result: Result<unknown> | undefined): boolean {
    if (result === undefined) return false;
    actionError = result.ok ? undefined : result.error;
    return result.ok;
  }

  async function setHold(on: boolean): Promise<void> {
    if (!on && !deps.confirm(translator(language)("header.release_question"))) return;
    if (report(await run(() => client.hold(on)))) await afterHold();
    else if (!halted()) render();
  }

  async function valveAction(action: string, valveId: string): Promise<void> {
    if (action === "forget") {
      const name = state?.valves.find((valve) => valve.valveId === valveId)?.name ?? valveId;
      if (!deps.confirm(translator(language)("valve.forget_question", { name }))) return;
    }
    const result = await run(() =>
      action === "refresh"
        ? client.refresh(valveId)
        : action === "restore"
          ? client.restore(valveId)
          : client.forget(valveId),
    );
    report(result);
    if (!halted()) render();
  }

  async function acceptOriginals(valveId: string): Promise<void> {
    const name = state?.pending.find((entry) => entry.valveId === valveId)?.name ?? valveId;
    if (!deps.confirm(translator(language)("pending.accept_question", { name }))) return;
    report(await run(() => client.acceptOriginals(valveId)));
    if (!halted()) render();
  }

  /** Arming and disarming ask first; the disarm question lists each output with its state. */
  async function heatNetworkArmed(networkId: string, armed: boolean): Promise<void> {
    const t = translator(language);
    const network = state?.heatNetworks?.find((entry) => entry.id === networkId);
    const name =
      network === undefined ? networkId : network.implicit ? t("heat.house") : network.name;
    const question = armed
      ? t("heat.arm_question", { name })
      : t("heat.disarm_question", {
          name,
          outputs: (network?.outputs ?? [])
            .map((output) => `${output.entity}: ${outputStateText(output.entityState, t)}`)
            .join("\n"),
        });
    if (!deps.confirm(question)) return;
    if (report(await run(() => client.heatNetworkArmed(networkId, armed)))) await afterHold();
    else if (!halted()) render();
  }

  async function resumeRoom(roomId: string): Promise<void> {
    report(await run(() => client.resume(roomId)));
    if (!halted()) render();
  }

  /** Reads the two vacation fields (house zone) and sends the range, or clears it. */
  async function vacation(set: boolean): Promise<void> {
    if (!set) {
      if (report(await run(() => client.clearVacation()))) vacationDraft = undefined;
      if (!halted()) render();
      return;
    }
    const zone = state?.timeZone ?? "UTC";
    const from = fromLocalField(fieldValue("vacation-from"), zone);
    const until = fromLocalField(fieldValue("vacation-until"), zone);
    if (from === undefined || until === undefined) {
      actionError = { code: "vacation_range_invalid", message: "", data: {} };
      render();
      return;
    }
    if (report(await run(() => client.setVacation(from, until)))) vacationDraft = undefined;
    if (!halted()) render();
  }

  function fieldValue(name: string): string {
    const input = root.querySelector(`input[data-field="${name}"]`);
    return input instanceof HTMLInputElement ? input.value : "";
  }

  async function resetThermostats(): Promise<void> {
    if (!deps.confirm(translator(language)("room.reset_confirm"))) return;
    report(await run(() => client.resetThermostats()));
    if (!halted()) render();
  }

  async function dismissUpgrade(): Promise<void> {
    report(await run(() => client.dismissUpgrade()));
    if (!halted()) render();
  }

  async function importOriginals(acceptEmpty: boolean): Promise<void> {
    if (acceptEmpty && !deps.confirm(translator(language)("originals.import_empty_question"))) {
      return;
    }
    const result = await run(() => client.importOriginals(acceptEmpty));
    if (report(result)) offerEmpty = false;
    else if (result !== undefined && !result.ok && result.error.code === "no_originals_copy") {
      offerEmpty = true;
    }
    if (!halted()) render();
  }

  async function changePlan(apply: boolean): Promise<void> {
    const sent = request(editor);
    const result = await run<PlanView>(() => (apply ? client.apply(sent) : client.preview(sent)));
    if (result === undefined || halted()) return;
    if (!result.ok) editor = refused(editor, result.error);
    else {
      editor = apply ? applied(editor, sent, result.value) : previewed(editor, sent, result.value);
    }
    render();
  }

  function setLanguage(next: Language): void {
    language = next;
    try {
      deps.storage.setItem(LANGUAGE_KEY, next);
    } catch {
      // A storage that cannot be written is ignored; the page still switches.
    }
    render();
  }

  function onClick(event: Event): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const control = target.closest("button[data-action]");
    if (!(control instanceof HTMLButtonElement) || control.disabled) return;
    const action = control.dataset.action ?? "";
    const valveId = control.dataset.valveId ?? "";
    switch (action) {
      case "hold":
        void setHold(true);
        break;
      case "release":
        void setHold(false);
        break;
      case "refresh":
      case "restore":
      case "forget":
        void valveAction(action, valveId);
        break;
      case "accept-originals":
        void acceptOriginals(valveId);
        break;
      case "arm":
      case "disarm":
        void heatNetworkArmed(control.dataset.networkId ?? "", action === "arm");
        break;
      case "resume":
        void resumeRoom(control.dataset.roomId ?? "");
        break;
      case "vacation-set":
        void vacation(true);
        break;
      case "vacation-clear":
        void vacation(false);
        break;
      case "reset-thermostats":
        void resetThermostats();
        break;
      case "dismiss-upgrade":
        void dismissUpgrade();
        break;
      case "import":
        void importOriginals(false);
        break;
      case "import-empty":
        void importOriginals(true);
        break;
      case "preview":
        void changePlan(false);
        break;
      case "apply":
        void changePlan(true);
        break;
      case "reload":
        void run(() => client.config()).then((result) => {
          if (result === undefined || halted()) return;
          editor = result.ok ? loaded(result.value) : loadFailed(editor.baseRevision, result.error);
          render();
        });
        break;
      case "language": {
        const next = control.dataset.language;
        if (isLanguage(next)) setLanguage(next);
        break;
      }
      default:
        break;
    }
  }

  /** Keeps the vacation fields as typed when `event` comes from one; returns whether it did. */
  function keptDraft(event: Event): boolean {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.dataset.field?.startsWith("vacation-")) {
      return false;
    }
    vacationDraft = {
      from: fieldValue("vacation-from"),
      until: fieldValue("vacation-until"),
    };
    return true;
  }

  function onChange(event: Event): void {
    if (keptDraft(event)) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return;
    if (target.dataset.action !== "overwrite") return;
    editor = overwriteToggled(editor, target.checked);
    render();
  }

  function onInput(event: Event): void {
    if (keptDraft(event) || event.target !== textarea) return;
    editor = edited(editor, textarea.value);
    render();
  }

  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);

  let eventSeen = false;
  const events = deps.connect({
    onState(next) {
      if (halted()) return;
      eventSeen = true;
      state = next;
      startError = undefined;
      if (configLoaded) {
        const checked = serverRevision(editor, next.revision);
        editor = checked.state;
        if (checked.reload || (retryConfig && !editor.dirty)) void loadConfig();
      }
      render();
    },
    onStatus(next) {
      if (halted()) return;
      status = next;
      render();
    },
  });

  render();
  void client.state().then((result) => {
    if (halted()) return;
    if (result.ok) {
      if (!eventSeen) state = result.value;
    } else {
      startError = result.error;
    }
    render();
  });
  void loadConfig();

  return {
    stop() {
      stopped = true;
      events.close();
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      root.removeEventListener("input", onInput);
    },
  };
}

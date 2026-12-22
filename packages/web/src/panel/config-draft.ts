import type { ApiError, StateView } from "@heatmaster/core";
import type { LitElement, ReactiveController } from "lit";
import type { ConfigBase, ConfigEdit, RawDocument } from "./config-form.ts";
import { emit } from "./panel-events.ts";
import type { ActionKey } from "./store.ts";

/** What a form's element tells its `ConfigDraft`. */
export type DraftOwner<Form, Field> = Readonly<{
  /** The room or schedule the form edits; another one drops the draft. */
  id(): string | undefined;
  /** Only an admin's form reads the config. */
  admin(): boolean;
  state(): StateView | undefined;
  /** The refusal the store keeps under `key`; a new edit dismisses it. */
  error(): ApiError | undefined;
  /** A typed text that cannot be in the form is on screen: it counts as unsaved. */
  invalid(): boolean;
  /**
   * A text is typed that is not in the form yet: it counts as unsaved too, and may be saved. The
   * host takes it into the form before it calls `save`.
   */
  typing(): boolean;
  key(id: string): ActionKey;
  /** The config no longer holds the thing; `read` is not called for such a config. */
  missing(config: RawDocument, id: string): boolean;
  read(config: RawDocument, id: string): Form;
  edit(id: string, from: Form, to: Form): ConfigEdit;
  /** The draft may be let go for the form of the base. */
  same(a: Form, b: Form): boolean;
  /** The fields a save would write. */
  changed(from: Form, to: Form): readonly Field[];
  /** `form` with one field as `theirs` has it. */
  take(form: Form, theirs: Form, field: Field): Form;
}>;

/** A field that this form and someone else changed to different values. */
export type FieldConflict<Form, Field> = Readonly<{ field: Field; theirs: Form }>;

/** How the last save ended; a refusal is the store's error under the form's key. */
export type SaveOutcome =
  Readonly<{ kind: "saved"; revision: number }> | Readonly<{ kind: "changed_elsewhere" }>;

type Held<Form, Field> = Readonly<{
  base: ConfigBase | undefined;
  loadError: ApiError | undefined;
  draft: Form | undefined;
  busy: boolean;
  outcome: SaveOutcome | undefined;
  conflict: readonly FieldConflict<Form, Field>[];
  refusedConfig: RawDocument | undefined;
}>;

/**
 * Holds a form over the config for the element that shows it: the config it was read from (the
 * base), the draft, saving, and conflicts.
 *
 * The base is read again on a new revision only while there is no draft and no text that is typed or
 * invalid, so a state message never resets what a person typed. A save sends the draft's changes as one edit
 * (`saveEdit`). When someone else changed one of the same values, the draft stays, the fresh config
 * becomes the base, and each field both changed is in `conflict` until `useTheirs` or `keepMine`
 * answers it; nothing is saved before that. `hm-app` hears of unsaved changes through
 * `hm-draft-changed`.
 */
export class ConfigDraft<Form, Field> implements ReactiveController {
  private readonly host: LitElement;
  private readonly owner: DraftOwner<Form, Field>;
  private held: Held<Form, Field> = {
    base: undefined,
    loadError: undefined,
    draft: undefined,
    busy: false,
    outcome: undefined,
    conflict: [],
    refusedConfig: undefined,
  };
  private id: string | undefined = undefined;
  /** Counts the things edited; a save answered after a change of thing is not this form's. */
  private visit = 0;
  /** Counts the config reads; an answer to a read that is no longer wanted is dropped. */
  private reads = 0;
  private reading = false;
  /** The last state whose revision was compared with the base's. */
  private followed: StateView | undefined = undefined;
  /** A save found the thing gone and its draft was dropped; until the config holds it again. */
  private lost = false;
  /** The last draft state told to `hm-app`. */
  private reported = false;
  private top: HTMLElement | undefined = undefined;

  constructor(host: LitElement, owner: DraftOwner<Form, Field>) {
    this.host = host;
    this.owner = owner;
    host.addController(this);
  }

  /** The config the form edits; undefined until read (never for a family member). */
  get base(): ConfigBase | undefined {
    return this.held.base;
  }

  /** Why the first read failed. */
  get loadError(): ApiError | undefined {
    return this.held.loadError;
  }

  /** The form as edited; undefined while it follows the base. */
  get draft(): Form | undefined {
    return this.held.draft;
  }

  /** Whether a save is in flight; the host locks its controls, as edits are not taken. */
  get busy(): boolean {
    return this.held.busy;
  }

  get outcome(): SaveOutcome | undefined {
    return this.held.outcome;
  }

  /** The questions still open after a save found the config changed elsewhere. */
  get conflict(): readonly FieldConflict<Form, Field>[] {
    return this.held.conflict;
  }

  /** The document of the last refused save: the paths of its issues count in this one. */
  get refusedConfig(): RawDocument | undefined {
    return this.held.refusedConfig;
  }

  /** The config was read, and the thing is not in it. */
  get gone(): boolean {
    const { base } = this.held;
    return base !== undefined && this.id !== undefined && this.owner.missing(base.config, this.id);
  }

  /** The thing is gone, and a draft of it was lost with it. */
  get dropped(): boolean {
    return this.lost && this.gone;
  }

  /** The form as the base holds it. */
  get baseline(): Form | undefined {
    const { base } = this.held;
    return base === undefined || this.id === undefined || this.gone
      ? undefined
      : this.owner.read(base.config, this.id);
  }

  /** The form to show. */
  get form(): Form | undefined {
    return this.held.draft ?? this.baseline;
  }

  /** Whether leaving would lose something: a change a save would write, or a typed text. */
  get unsaved(): boolean {
    return this.differs() || this.owner.invalid() || this.owner.typing();
  }

  get canSave(): boolean {
    return (
      !this.held.busy &&
      this.held.conflict.length === 0 &&
      !this.owner.invalid() &&
      (this.differs() || this.owner.typing())
    );
  }

  hostConnected(): void {
    // The outermost element around the host (hm-app): once the host is out of the page, its own
    // events reach nobody.
    let root = this.host.getRootNode();
    let top: HTMLElement = this.host.ownerDocument.body;
    while (root instanceof ShadowRoot && root.host instanceof HTMLElement) {
      top = root.host;
      root = top.getRootNode();
    }
    this.top = top;
    // An element put back in the page tells of its draft again, and follows the config again.
    this.host.requestUpdate();
  }

  hostDisconnected(): void {
    this.report(false);
  }

  hostUpdate(): void {
    const id = this.owner.id();
    if (id !== this.id) {
      this.id = id;
      this.visit += 1;
      this.lost = false;
      this.set({ draft: undefined, outcome: undefined, conflict: [], refusedConfig: undefined });
    }
    this.follow();
  }

  hostUpdated(): void {
    // A save may be answered after the host left the page, when nobody can act on its draft.
    if (!this.host.isConnected) return;
    if (this.lost && !this.gone) {
      this.lost = false;
      emit(this.host, "hm-draft-changed", { changed: false, dropped: false });
    }
    this.report(this.owner.admin() && this.unsaved);
  }

  /** Changes the form; `typing`: by a text that may be half typed. */
  edit(form: Form, typing = false): void {
    if (this.held.busy || this.baseline === undefined) return;
    this.set({ draft: form, outcome: undefined });
    this.dismissRefusal();
    if (!typing) this.settle();
  }

  /**
   * Lets go of a draft that is the same as the base, so that the form follows the config again, and
   * of a question whose field has their value by now. Not while a text is typed: `24.` equals a
   * saved 24, and the input would be rewritten.
   */
  settle(): void {
    const { draft, busy, conflict } = this.held;
    const { baseline } = this;
    if (draft === undefined || baseline === undefined || busy) return;
    if (this.owner.same(baseline, draft)) {
      this.set({ draft: undefined, conflict: [] });
      return;
    }
    const changed = this.owner.changed(baseline, draft);
    this.set({ conflict: conflict.filter((item) => changed.includes(item.field)) });
  }

  discard(): void {
    if (this.held.busy) return;
    this.set({ draft: undefined, outcome: undefined, conflict: [] });
    this.dismissRefusal();
  }

  /** Answers the field's conflict with the other person's value. */
  useTheirs(field: Field): void {
    const { draft, conflict } = this.held;
    const asked = conflict.find((item) => item.field === field);
    if (draft === undefined || asked === undefined) return;
    this.set({ draft: this.owner.take(draft, asked.theirs, field) });
    this.keepMine(field);
    this.settle();
  }

  /** Answers the field's conflict with this form's value. */
  keepMine(field: Field): void {
    this.set({ conflict: this.held.conflict.filter((item) => item.field !== field) });
  }

  save(): void {
    const { id, baseline, visit } = this;
    const { base, draft } = this.held;
    if (!this.canSave || !this.differs()) return;
    if (id === undefined || base === undefined || baseline === undefined || draft === undefined) {
      return;
    }
    // The answer to an earlier read would be older than what this save makes.
    if (this.reading) this.dropRead();
    this.set({ busy: true, outcome: undefined });
    emit(this.host, "hm-save-config", {
      key: this.owner.key(id),
      base,
      edit: this.owner.edit(id, baseline, draft),
      done: (outcome) => {
        this.set({ busy: false });
        if (visit !== this.visit) return;
        // Not before: until the answer the store keeps the refusal that this document places.
        this.set({ refusedConfig: outcome.kind === "refused" ? outcome.config : undefined });
        if (outcome.kind === "saved") {
          this.passStates(outcome.revision);
          this.set({
            base: { revision: outcome.revision, config: outcome.config },
            draft: undefined,
            outcome: { kind: "saved", revision: outcome.revision },
          });
        } else if (outcome.kind === "changed_elsewhere") {
          this.passStates(outcome.current.revision);
          this.rebase(id, baseline, draft, outcome.current);
        }
      },
    });
  }

  private set(change: Partial<Held<Form, Field>>): void {
    this.held = { ...this.held, ...change };
    this.host.requestUpdate();
  }

  private differs(): boolean {
    const { draft } = this.held;
    const { baseline } = this;
    return (
      draft !== undefined &&
      baseline !== undefined &&
      this.owner.changed(baseline, draft).length > 0
    );
  }

  /** Whether something on screen would be lost if the base were read again. */
  private inUse(): boolean {
    return this.held.draft !== undefined || this.owner.invalid() || this.owner.typing();
  }

  /**
   * Reads the config the first time, and again when the state names another revision. A state that
   * comes while the form is in use, or out of the page, is looked at once it no longer is. Out of
   * the page nobody would hear the request, and its answer would be waited for without end.
   */
  private follow(): void {
    const { base, busy, loadError } = this.held;
    if (!this.host.isConnected || !this.owner.admin() || this.reading || busy) return;
    if (base === undefined) {
      if (loadError === undefined) this.load();
      return;
    }
    const state = this.owner.state();
    if (state === undefined || state === this.followed || this.inUse()) return;
    this.followed = state;
    if (state.revision !== base.revision) this.load();
  }

  /** The base is now of `revision`: a state up to it has nothing new, a later one is looked at. */
  private passStates(revision: number): void {
    const state = this.owner.state();
    if (state !== undefined && state.revision <= revision) this.followed = state;
  }

  private load(): void {
    this.reads += 1;
    const read = this.reads;
    this.reading = true;
    this.followed = this.owner.state();
    emit(this.host, "hm-load-config", {
      done: (result) => {
        if (read !== this.reads) return;
        this.reading = false;
        if (!result.ok) {
          this.set(this.held.base === undefined ? { loadError: result.error } : {});
        } else if (this.held.base !== undefined && this.inUse()) {
          // Even when the draft's values equal the base: a half-typed text would be rewritten.
          this.dropRead();
        } else {
          this.set({
            base: { revision: result.value.revision, config: result.value.config },
            loadError: undefined,
          });
        }
      },
    });
  }

  /** Forgets the last read, whose state is then looked at again. */
  private dropRead(): void {
    this.reads += 1;
    this.reading = false;
    this.followed = undefined;
  }

  /**
   * Puts the draft on the config as someone else left it: their values for the fields this form did
   * not change, this form's for the others, and a question for each field both changed.
   */
  private rebase(id: string, from: Form, mine: Form, current: ConfigBase): void {
    if (this.owner.missing(current.config, id)) {
      this.lost = true;
      this.set({ base: current, draft: undefined });
      if (this.host.isConnected) {
        this.reported = false;
        emit(this.host, "hm-draft-changed", { changed: false, dropped: true });
      }
      return;
    }
    const theirs = this.owner.read(current.config, id);
    const here = this.owner.changed(from, mine);
    const apart = this.owner.changed(theirs, mine);
    const there = this.owner.changed(from, theirs);
    const asked = there.filter((field) => here.includes(field) && apart.includes(field));
    const draft = there
      .filter((field) => !asked.includes(field))
      .reduce((form, field) => this.owner.take(form, theirs, field), mine);
    this.set({
      base: current,
      draft: this.owner.same(theirs, draft) ? undefined : draft,
      outcome: { kind: "changed_elsewhere" },
      conflict: asked.map((field) => ({ field, theirs })),
    });
  }

  /** Tells `hm-app` when the form gets its first unsaved change and when it holds none any more. */
  private report(changed: boolean): void {
    if (changed === this.reported) return;
    this.reported = changed;
    const from = this.host.isConnected ? this.host : (this.top ?? this.host);
    emit(from, "hm-draft-changed", { changed, dropped: false });
  }

  /** A refusal is of the form as it was sent, not as it is now. */
  private dismissRefusal(): void {
    if (this.owner.error() === undefined || this.id === undefined) return;
    emit(this.host, "hm-dismiss-error", { key: this.owner.key(this.id) });
  }
}

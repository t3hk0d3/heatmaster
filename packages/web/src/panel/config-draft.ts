import type { ApiError, StateView } from "@heatmaster/core";
import type { LitElement, ReactiveController } from "lit";
import type { Translate } from "../i18n.ts";
import { followedNews } from "./config-form.ts";
import type { ConfigBase, ConfigEdit, RawDocument } from "./config-form.ts";
import { lastSave, openQuestions, rebase, stillOnTheirWay } from "./draft-outcome.ts";
import type { FieldConflict, FormFields, SaveOutcome, SentForm } from "./draft-outcome.ts";
import { emit } from "./panel-events.ts";
import type { ActionKey } from "./store.ts";

/** What a form's element tells its `ConfigDraft`. */
export type DraftOwner<Form, Field, Part> = FormFields<Form, Field, Part> &
  Readonly<{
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
  }>;

/** A draft that went with its thing; `unanswered`: a save of it may have been applied before that. */
export type DroppedDraft = Readonly<{ unanswered: boolean }>;

type Held<Form, Field, Part> = Readonly<{
  base: ConfigBase | undefined;
  loadError: ApiError | undefined;
  draft: Form | undefined;
  busy: boolean;
  outcome: SaveOutcome | undefined;
  /** Goes with the outcome. */
  news: readonly ((t: Translate) => string)[];
  conflict: readonly FieldConflict<Form, Field, Part>[];
  refusedConfig: RawDocument | undefined;
}>;

/**
 * Holds a form over the config for the element that shows it: the config it was read from (the
 * base), the draft, saving, and conflicts.
 *
 * The base is read again on a new revision only while there is no draft and no text that is typed or
 * invalid, so a state message never resets what a person typed. A save sends the draft's changes as
 * one edit (`saveEdit`). When someone else changed one of the same fields, the draft stays, the
 * fresh config becomes the base, what only they changed is put into the draft, and what both changed
 * is in `conflict` until `useTheirs` or `keepMine` answers it; nothing is saved before that. A
 * value that the draft only follows (`Followed`) stops a save in the same way when it changed: the
 * form then shows the new one, `news` says so, and there is no question, so the next save goes on.
 *
 * A save without an answer may have been applied. The config is then read, at once and again with
 * each state while that fails, and compared with what was sent (`draft-outcome.ts`), so that this
 * person's own save is never taken for someone else's. One that is not there may still arrive, so
 * it is looked for on each new revision, until another one took its place. Meanwhile the form can be
 * edited, saved or discarded.
 * `hm-app` hears of unsaved changes through `hm-draft-changed`.
 */
export class ConfigDraft<Form, Field, Part> implements ReactiveController {
  private readonly host: LitElement;
  private readonly owner: DraftOwner<Form, Field, Part>;
  private held: Held<Form, Field, Part> = {
    base: undefined,
    loadError: undefined,
    draft: undefined,
    busy: false,
    outcome: undefined,
    news: [],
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
  /** The config was found without the thing and its draft was dropped; until it holds it again. */
  private lost: DroppedDraft | undefined = undefined;
  /** The saves without an answer that the config may still turn out to hold. */
  private sent: readonly SentForm<Form>[] = [];
  /** The draft holds a text that may be half typed, which a new base could rewrite. */
  private halfTyped = false;
  /** The last draft state told to `hm-app`. */
  private reported: Readonly<{ changed: boolean; unanswered: boolean }> = {
    changed: false,
    unanswered: false,
  };
  private top: HTMLElement | undefined = undefined;

  constructor(host: LitElement, owner: DraftOwner<Form, Field, Part>) {
    this.host = host;
    this.owner = owner;
    host.addController(this);
  }

  /** The config the form edits; undefined until read (never for a family member). */
  get base(): ConfigBase | undefined {
    return this.held.base;
  }

  /** Why the first read failed; it is repeated with the next state. */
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

  /** What to say of values that a choice in the draft follows and that the config read has changed. */
  get news(): readonly ((t: Translate) => string)[] {
    return this.held.news;
  }

  /** The questions still open after a save found the config changed elsewhere. */
  get conflict(): readonly FieldConflict<Form, Field, Part>[] {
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

  /** The draft that was lost with the thing, while that is gone. */
  get dropped(): DroppedDraft | undefined {
    return this.gone ? this.lost : undefined;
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
    return (
      this.differs() ||
      this.owner.invalid() ||
      this.owner.typing() ||
      // The base may no longer be what is saved, so a draft like it may be a change.
      (this.unanswered && this.held.draft !== undefined)
    );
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
    this.report(false, false);
  }

  hostUpdate(): void {
    const id = this.owner.id();
    if (id !== this.id) {
      this.id = id;
      this.visit += 1;
      this.lost = undefined;
      this.sent = [];
      this.halfTyped = false;
      this.set({ draft: undefined, outcome: undefined, conflict: [], refusedConfig: undefined });
    }
    this.follow();
  }

  hostUpdated(): void {
    // A save may be answered after the host left the page, when nobody can act on its draft.
    if (!this.host.isConnected) return;
    if (this.lost !== undefined && !this.gone) {
      this.lost = undefined;
      emit(this.host, "hm-draft-changed", { changed: false, dropped: false, unanswered: false });
    }
    const changed = this.owner.admin() && this.unsaved;
    this.report(changed, changed && this.waiting);
  }

  /**
   * Whether a save of the changes may be in force or still come to be, so that nothing may call them
   * lost: also after a read without it. A discarded one is no news of the changes made since.
   */
  get waiting(): boolean {
    return this.held.busy || this.sent.some((save) => !save.discarded);
  }

  /** Changes the form; `typing`: by a text that may be half typed. */
  edit(form: Form, typing = false): void {
    if (this.held.busy || this.baseline === undefined) return;
    this.halfTyped = typing;
    this.set({ draft: form, outcome: this.stillUnanswered() });
    this.dismissRefusal();
    emit(this.host, "hm-form-edited", {});
    if (!typing) this.settle();
  }

  /**
   * Lets go of a draft that is the same as the base, so that the form follows the config again, and
   * of the questions, or parts of them, that have their value by now. Not while a text is typed:
   * `24.` equals a saved 24, and the input would be rewritten. Nor while a save has no answer: the
   * config may hold that one, and then this draft takes it back.
   */
  settle(): void {
    const { draft, busy, conflict } = this.held;
    const { baseline } = this;
    if (draft === undefined || baseline === undefined || busy) return;
    this.halfTyped = false;
    if (this.owner.same(baseline, draft) && !this.unanswered) {
      this.letGo();
      this.set({ draft: undefined, conflict: [] });
      return;
    }
    this.set({ conflict: openQuestions(this.owner, draft, conflict) });
  }

  discard(): void {
    if (this.held.busy) return;
    this.halfTyped = false;
    this.letGo();
    const unanswered = this.stillUnanswered();
    this.set({
      draft: undefined,
      outcome: unanswered === undefined ? undefined : { ...unanswered, discarded: true },
      conflict: [],
    });
    this.dismissRefusal();
  }

  /** Answers the field's conflict with the other person's value of what is asked. */
  useTheirs(field: Field): void {
    const { draft, conflict } = this.held;
    const asked = conflict.find((item) => item.field === field);
    if (draft === undefined || asked === undefined) return;
    this.set({ draft: this.owner.take(draft, asked.theirs, field, asked.parts) });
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
    this.halfTyped = false;
    this.set({ busy: true, outcome: this.stillUnanswered() });
    const edit = this.owner.edit(id, baseline, draft);
    // While an earlier save may have been applied, the config is looked at before this one is applied
    // to a later revision: someone may have changed that one back since.
    const paths = this.sent.length > 0 ? undefined : edit.paths;
    emit(this.host, "hm-save-config", {
      key: this.owner.key(id),
      base,
      edit: { ...edit, paths },
      done: (outcome) => {
        this.set({ busy: false });
        if (visit !== this.visit) return;
        // Not before: until the answer the store keeps the refusal that this document places.
        this.set({ refusedConfig: outcome.kind === "refused" ? outcome.config : undefined });
        if (outcome.kind === "saved") {
          this.sent = [];
          this.passStates(outcome.revision);
          this.set({
            base: { revision: outcome.revision, config: outcome.config },
            draft: undefined,
            outcome: { kind: "saved", revision: outcome.revision },
          });
        } else if (outcome.kind === "changed_elsewhere") {
          this.compare(id, outcome.current);
        } else if (outcome.kind === "unanswered") {
          const { revision } = outcome.base;
          const save = { revision, from: baseline, form: draft, discarded: false };
          this.sent = [...this.sent, save];
          this.set({
            outcome: { kind: "unanswered", error: outcome.error, discarded: false },
          });
        }
        // Whatever the answer to this one, an earlier one may still have none.
        if (this.unanswered) this.followed = undefined;
      },
    });
  }

  private set(change: Partial<Held<Form, Field, Part>>): void {
    const news = "outcome" in change ? [] : this.held.news;
    this.held = { ...this.held, news, ...change };
    this.host.requestUpdate();
  }

  private get unanswered(): boolean {
    return this.held.outcome?.kind === "unanswered";
  }

  /** The outcome while it is unknown: an edit or another save does not end that. */
  private stillUnanswered(): Extract<SaveOutcome, { kind: "unanswered" }> | undefined {
    const { outcome } = this.held;
    return outcome?.kind === "unanswered" ? outcome : undefined;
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

  /**
   * Whether something on screen would be lost if the base were read again. A draft is not while a
   * save without an answer may still arrive: it is then put on the new base.
   */
  private inUse(): boolean {
    if (this.halfTyped || this.owner.invalid() || this.owner.typing()) return true;
    const { draft, conflict } = this.held;
    return draft !== undefined && (this.sent.length === 0 || conflict.length > 0);
  }

  /**
   * Reads the config the first time, and again when the state names another revision or a save got
   * no answer. While the form has no base, or that save no answer, a read that failed is repeated
   * with the next state. A state that comes while the form is in use, or out of the page, is looked
   * at once it no longer is. Out of the page nobody would hear the request, and its answer would be
   * waited for without end.
   */
  private follow(): void {
    const { base, busy, loadError } = this.held;
    if (!this.host.isConnected || !this.owner.admin() || this.reading || busy) return;
    const state = this.owner.state();
    if (base === undefined) {
      if (loadError === undefined || state !== this.followed) this.load();
      return;
    }
    if (state === undefined || state === this.followed || this.inUse()) return;
    this.followed = state;
    if (this.unanswered || state.revision !== base.revision) this.load();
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
          return;
        }
        const { revision, config } = result.value;
        if (this.held.base === undefined) {
          this.set({ base: { revision, config }, loadError: undefined });
        } else if (this.inUse()) {
          // Even when the draft's values equal the base: a half-typed text would be rewritten.
          this.dropRead();
        } else if (this.sent.length > 0 && this.id !== undefined) {
          this.compare(this.id, { revision, config });
        } else this.set({ base: { revision, config } });
      },
    });
  }

  /** Forgets the last read, whose state is then looked at again. */
  private dropRead(): void {
    this.reads += 1;
    this.reading = false;
    this.followed = undefined;
  }

  /** The person no longer asks for what the saves without an answer were to change. */
  private letGo(): void {
    this.sent = this.sent.map((save) => ({ ...save, discarded: true }));
  }

  /**
   * Takes the config as it now is for the base, and says what became of the last save: whether the
   * config holds a save that got no answer, and what others changed since the old base.
   */
  private compare(id: string, current: ConfigBase): void {
    const { baseline: base, sent } = this;
    const { base: shownOn, draft, outcome } = this.held;
    const { revision } = current;
    this.passStates(revision);
    if (shownOn === undefined || base === undefined || this.owner.missing(current.config, id)) {
      // Only one save makes the very next revision: that one took the thing away.
      const applied = sent.some((save) => !save.discarded && revision > save.revision + 1);
      this.sent = [];
      this.loseThing(current, draft === undefined ? undefined : { unanswered: applied });
      return;
    }
    const theirs = this.owner.read(current.config, id);
    this.sent = stillOnTheirWay(sent, revision);
    if (draft === undefined) {
      const last = lastSave(this.owner, { theirs, revision, sent });
      // When nobody waits for an answer, only what is in force is news.
      const news = this.unanswered || last?.extent === "all" || last?.extent === "part";
      this.set({
        base: current,
        outcome: news ? { kind: "checked", last, added: false } : outcome,
      });
      return;
    }
    const rebased = rebase(this.owner, { base, draft, theirs, revision, sent });
    // Compared as the form shows them, before and now: a week that it still shows as drawn is no news.
    const edit = this.owner.edit(id, base, draft);
    const news = followedNews(
      edit,
      edit.change(shownOn.config),
      this.owner.edit(id, theirs, rebased.draft).change(current.config),
    );
    const saved = rebased.outcome.kind === "saved";
    const done = saved || this.owner.same(theirs, rebased.draft);
    if (saved) this.sent = [];
    else if (done) this.letGo();
    this.set({ ...rebased, news, base: current, draft: done ? undefined : rebased.draft });
    // One of a later try has nothing left that it is about.
    if (done) this.dismissRefusal();
  }

  /** The config no longer holds the thing; `dropped`: a draft of it goes too. */
  private loseThing(current: ConfigBase, dropped: DroppedDraft | undefined): void {
    this.halfTyped = false;
    this.set({ base: current, draft: undefined, outcome: undefined, conflict: [] });
    if (dropped === undefined) return;
    this.lost = dropped;
    if (!this.host.isConnected) return;
    this.reported = { changed: false, unanswered: false };
    emit(this.host, "hm-draft-changed", { changed: false, dropped: true, ...dropped });
  }

  /**
   * Tells `hm-app` when the form gets its first unsaved change, when it holds none any more, and
   * whether a save of them has no answer and may be applied.
   */
  private report(changed: boolean, unanswered: boolean): void {
    if (changed === this.reported.changed && unanswered === this.reported.unanswered) return;
    this.reported = { changed, unanswered };
    const from = this.host.isConnected ? this.host : (this.top ?? this.host);
    emit(from, "hm-draft-changed", { changed, dropped: false, unanswered });
  }

  /** A refusal is of the form as it was sent, not as it is now. */
  private dismissRefusal(): void {
    if (this.owner.error() === undefined || this.id === undefined) return;
    emit(this.host, "hm-dismiss-error", { key: this.owner.key(this.id) });
  }
}

import type { ApiError, StateView } from "@heatmaster/core";
import type { LitElement, ReactiveController } from "lit";
import type { ConfigBase, ConfigEdit, Merged, RawDocument } from "./config-form.ts";
import { emit } from "./panel-events.ts";
import type { ActionKey } from "./store.ts";

/** What a form's element tells its `ConfigDraft`. */
export type DraftOwner<Form, Field, Part> = Readonly<{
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
  /** `form` with one field as `theirs` has it, or only the named parts of the field. */
  take(form: Form, theirs: Form, field: Field, parts?: readonly Part[]): Form;
  /** Puts two people's changes of one field together, each made on `from`. */
  merge(from: Form, mine: Form, theirs: Form, field: Field): Merged<Form, Part>;
}>;

/**
 * What this form and someone else changed to different values: the named parts of the field, or the
 * field as a whole when it has none.
 */
export type FieldConflict<Form, Field, Part> = Readonly<{
  field: Field;
  theirs: Form;
  parts: readonly Part[];
}>;

/**
 * What became of the last save. A refusal by Heatmaster is no outcome: it is the store's error
 * under the form's key.
 */
export type SaveOutcome =
  /** The config holds the change, as of this revision. */
  | Readonly<{ kind: "saved"; revision: number }>
  /** Not saved: others changed the config. `added`: some of it was put into the form. */
  | Readonly<{ kind: "changed_elsewhere"; added: boolean }>
  /** No answer came, so it may be saved; `discarded`: the draft was let go of since. */
  | Readonly<{ kind: "unanswered"; error: ApiError; discarded: boolean }>
  /** The config was read after that: the change is not in it. */
  | Readonly<{ kind: "not_saved" }>
  /** The change is in it, and the form holds newer ones. */
  | Readonly<{ kind: "earlier_saved" }>
  /**
   * What the config holds of a change that was discarded before that was known; `unclear`: someone
   * else changed the same.
   */
  | Readonly<{ kind: "discarded"; change: "saved" | "not_saved" | "unclear" }>;

/** A form that was sent on a revision and whose answer never came. */
type Sent<Form> = Readonly<{ form: Form; revision: number }>;

/** How much of a sent form the config holds; `form`: the base with those fields. */
type Landed<Form> = Readonly<{ form: Form; extent: "all" | "unclear" | "none" }>;

type Held<Form, Field, Part> = Readonly<{
  base: ConfigBase | undefined;
  loadError: ApiError | undefined;
  draft: Form | undefined;
  busy: boolean;
  outcome: SaveOutcome | undefined;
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
 * is in `conflict` until `useTheirs` or `keepMine` answers it; nothing is saved before that.
 *
 * A save without an answer may have been applied. The config is then read, at once and again with
 * each state while that fails, and compared with what was sent (`compare`), so that this person's
 * own save is never taken for someone else's. Meanwhile the form can be edited, saved or discarded.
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
  /** The saves without an answer that the config may still turn out to hold. */
  private sent: readonly Sent<Form>[] = [];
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
      this.lost = false;
      this.sent = [];
      this.halfTyped = false;
      this.set({ draft: undefined, outcome: undefined, conflict: [], refusedConfig: undefined });
    }
    this.follow();
  }

  hostUpdated(): void {
    // A save may be answered after the host left the page, when nobody can act on its draft.
    if (!this.host.isConnected) return;
    if (this.lost && !this.gone) {
      this.lost = false;
      emit(this.host, "hm-draft-changed", { changed: false, dropped: false, unanswered: false });
    }
    const changed = this.owner.admin() && this.unsaved;
    this.report(changed, changed && (this.held.busy || this.unanswered));
  }

  /** Changes the form; `typing`: by a text that may be half typed. */
  edit(form: Form, typing = false): void {
    if (this.held.busy || this.baseline === undefined) return;
    this.halfTyped = typing;
    this.set({ draft: form, outcome: this.stillUnanswered() });
    this.dismissRefusal();
    if (!typing) this.settle();
  }

  /**
   * Lets go of a draft that is the same as the base, so that the form follows the config again, and
   * of a question whose field has their value by now. Not while a text is typed: `24.` equals a
   * saved 24, and the input would be rewritten. Nor while a save has no answer: the config may hold
   * that one, and then this draft takes it back.
   */
  settle(): void {
    const { draft, busy, conflict } = this.held;
    const { baseline } = this;
    if (draft === undefined || baseline === undefined || busy) return;
    this.halfTyped = false;
    if (this.owner.same(baseline, draft) && !this.unanswered) {
      this.set({ draft: undefined, conflict: [] });
      return;
    }
    const open = conflict.filter(({ field, theirs, parts }) => {
      const taken = this.owner.take(draft, theirs, field, parts);
      return this.owner.changed(draft, taken).length > 0;
    });
    this.set({ conflict: open });
  }

  discard(): void {
    if (this.held.busy) return;
    this.halfTyped = false;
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
    // What an earlier save without an answer changed is looked at too: once it went through, this
    // one is not applied over it as if nothing had happened.
    const before = this.sent.flatMap(({ form }) => this.owner.edit(id, baseline, form).paths);
    emit(this.host, "hm-save-config", {
      key: this.owner.key(id),
      base,
      edit: { ...edit, paths: [...edit.paths, ...before] },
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
          const others = this.sent.filter(
            (sent) => sent.revision !== revision || this.owner.changed(sent.form, draft).length > 0,
          );
          this.sent = [...others, { form: draft, revision }];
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
    this.held = { ...this.held, ...change };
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
   * Whether something on screen would be lost if the base were read again. A draft is not while
   * what became of a save is looked for: it is then put on the new base.
   */
  private inUse(): boolean {
    if (this.halfTyped || this.owner.invalid() || this.owner.typing()) return true;
    const { draft, outcome } = this.held;
    const sought =
      this.sent.length > 0 && (outcome?.kind === "unanswered" || outcome?.kind === "not_saved");
    return draft !== undefined && !sought;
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

  /**
   * Takes the config as it now is for the base, and says what became of the last save: whether the
   * config holds a save that got no answer, and what others changed since the old base.
   */
  private compare(id: string, current: ConfigBase): void {
    const { baseline: from } = this;
    const { draft, outcome } = this.held;
    this.passStates(current.revision);
    if (from === undefined || this.owner.missing(current.config, id)) {
      this.sent = [];
      this.loseThing(current, draft !== undefined);
      return;
    }
    const theirs = this.owner.read(current.config, id);
    const landed = this.landed(from, theirs, current.revision);
    // One sent on this very revision may still arrive; on an older one the server refuses it.
    this.sent =
      landed?.extent === "all"
        ? []
        : this.sent.filter(({ revision }) => revision >= current.revision);
    if (draft !== undefined) {
      this.rebase(from, draft, theirs, current, landed);
      return;
    }
    const change = { all: "saved", unclear: "unclear", none: "not_saved" } as const;
    const extent = landed?.extent ?? "none";
    // Without a question open, only a save that did go through is news.
    const news = outcome?.kind === "unanswered" || extent === "all";
    this.set({
      base: current,
      outcome: news ? { kind: "discarded", change: change[extent] } : outcome,
    });
  }

  /** The config no longer holds the thing; `drafted`: a draft of it goes too. */
  private loseThing(current: ConfigBase, drafted: boolean): void {
    this.halfTyped = false;
    this.set({ base: current, draft: undefined, outcome: undefined, conflict: [] });
    if (!drafted) return;
    this.lost = true;
    if (!this.host.isConnected) return;
    this.reported = { changed: false, unanswered: false };
    emit(this.host, "hm-draft-changed", { changed: false, dropped: true, unanswered: false });
  }

  /** What the config holds of the sent form that is closest to it; undefined: none can be in it. */
  private landed(from: Form, theirs: Form, revision: number): Landed<Form> | undefined {
    const apart = (form: Form): number => this.owner.changed(form, theirs).length;
    const [closest] = this.sent
      .filter((sent) => sent.revision < revision)
      .map(({ form }) => form)
      .sort((a, b) => apart(a) - apart(b));
    if (closest === undefined) return undefined;
    const fields = this.owner.changed(from, closest).map((field) => {
      if (!this.owner.changed(closest, theirs).includes(field)) return { field, holds: true };
      if (!this.owner.changed(from, theirs).includes(field)) return { field, holds: false };
      const { form, asked } = this.owner.merge(from, closest, theirs, field);
      if (asked !== undefined) return { field, holds: undefined };
      return { field, holds: !this.owner.changed(form, theirs).includes(field) };
    });
    const held = fields.filter(({ holds }) => holds === true);
    return {
      form: held.reduce((form, { field }) => this.owner.take(form, closest, field), from),
      extent:
        held.length === fields.length
          ? "all"
          : fields.every(({ holds }) => holds === false)
            ? "none"
            : "unclear",
    };
  }

  /**
   * Puts the draft on the config as it now is: what only others changed as they have it, the
   * draft's own changes as they are, and a question for what both changed. What the config holds of
   * a save without an answer is no one else's change.
   */
  private rebase(
    base: Form,
    mine: Form,
    theirs: Form,
    current: ConfigBase,
    landed: Landed<Form> | undefined,
  ): void {
    const { owner } = this;
    const from = landed?.form ?? base;
    const here = owner.changed(from, mine);
    const apart = owner.changed(theirs, mine);
    const conflict: FieldConflict<Form, Field, Part>[] = [];
    const draft = owner.changed(from, theirs).reduce((form, field) => {
      if (!here.includes(field)) return owner.take(form, theirs, field);
      if (!apart.includes(field)) return form;
      const merged = owner.merge(from, form, theirs, field);
      if (merged.asked !== undefined) conflict.push({ field, theirs, parts: merged.asked });
      return merged.form;
    }, mine);
    const added = owner.changed(mine, draft).length > 0;
    const left = owner.changed(theirs, draft).length > 0;
    const all = landed?.extent === "all";
    const outcome: SaveOutcome =
      !left && (all || here.length > 0)
        ? { kind: "saved", revision: current.revision }
        : added || conflict.length > 0
          ? { kind: "changed_elsewhere", added }
          : { kind: all ? "earlier_saved" : "not_saved" };
    const done = outcome.kind === "saved" || owner.same(theirs, draft);
    this.set({ base: current, draft: done ? undefined : draft, outcome, conflict });
    // One of a later try has nothing left that it is about.
    if (done) this.dismissRefusal();
  }

  /**
   * Tells `hm-app` when the form gets its first unsaved change, when it holds none any more, and
   * whether a save of them has no answer.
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

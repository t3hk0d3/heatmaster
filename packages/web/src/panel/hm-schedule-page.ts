import type {
  AbsenceMode,
  ApiError,
  MeView,
  ScheduleView,
  Season,
  StateView,
  Weekday,
} from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import { houseTracked } from "./child-lock-hint.ts";
import { ConfigDraft } from "./config-draft.ts";
import type { SaveOutcome } from "./draft-outcome.ts";
import type { PlacedRefusal } from "./config-form.ts";
import {
  FormWatch,
  askToDiscard,
  droppedText,
  formStyles,
  saveBar,
  saveNotes,
  waitingNote,
} from "./form-parts.ts";
import "./hm-schedule-house.ts";
import "./hm-schedule-year.ts";
import "./hm-week-advanced.ts";
import "./hm-week-presets.ts";
import { emit } from "./panel-events.ts";
import type { WeekEditorMethods, WeekEditorProperties } from "./panel-events.ts";
import {
  placeScheduleRefusal,
  scheduleEdit,
  scheduleFields,
  scheduleIn,
  schedulePartValue,
  scheduleParts,
  takeScheduleField,
} from "./schedule-edit.ts";
import type { ScheduleField } from "./schedule-edit.ts";
import {
  ABSENCE_MODES,
  SEASONS,
  heldParts,
  houseLock,
  houseModesProblem,
  houseTarget,
  openingView,
  sameForm,
  scheduleForm,
} from "./schedule-form.ts";
import type { ScheduleForm, SeasonForm } from "./schedule-form.ts";
import { headStyles, scheduleHead } from "./schedule-head.ts";
import { weekInForce, weekOfSeason } from "./schedule-now.ts";
import type { WeekFor } from "./schedule-now.ts";
import {
  HOUSE_PARTS,
  WEEK_PARTS,
  partNames,
  partNotes,
  partStyles,
  seasonControls,
} from "./schedule-parts.ts";
import { scheduleSync, waitingText } from "./schedule-sync.ts";
import type { ScheduleSync } from "./schedule-sync.ts";
import { sendingBlock } from "./sending.ts";
import { scheduleKey } from "./store.ts";
import { base } from "./theme.ts";
import { samePlans, sameWeek } from "./week.ts";
import type { DraftWeek } from "./week.ts";

type View = "presets" | "advanced";

const VIEW_TEXTS: Readonly<Record<View, TextKey>> = {
  presets: "panel.schedule.view.presets",
  advanced: "panel.schedule.view.advanced",
};
const VIEWS = Object.keys(VIEW_TEXTS) as readonly View[];

/**
 * One schedule's page: which week is edited (the default one or a season's), in which view, the
 * schedule across the year, saving, and how many valves are up to date. It opens on the week of the
 * season in force and stays on the week the person looks at, whatever changes meanwhile.
 *
 * `ConfigDraft` holds the draft, as in room setup. A family member sees the state's document with
 * every control locked, and so does an admin until the config is read. The week editors get
 * `editor` and report changes with the events of `WeekEditorProperties`; the selected block and
 * point, and that a text is typed or not valid (S15), are kept here. `hm-schedule-house` puts its
 * texts straight into the draft, so whether they are valid is read from the draft.
 */
export class HmSchedulePage extends LitElement {
  static override properties = {
    scheduleId: { attribute: false },
    state: { attribute: false },
    me: { attribute: false },
    error: { attribute: false },
    language: { attribute: false },
    view: { state: true },
    weekFor: { state: true },
    block: { state: true },
    point: { state: true },
    chosen: { state: true },
    invalid: { state: true },
    typing: { state: true },
    resets: { state: true },
  };

  static override styles = [
    base,
    headStyles,
    formStyles,
    partStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-4);
      }
      section,
      hm-schedule-house,
      hm-schedule-year {
        padding: var(--hm-space-3) var(--hm-space-4);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
      }
      section {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .chooser {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
      }
      section p {
        margin: 0;
      }
      .gone {
        margin: 0;
      }
      .waiting {
        display: block;
        overflow-wrap: anywhere;
      }
    `,
  ];

  declare scheduleId: string;
  declare state: StateView | undefined;
  declare me: MeView;
  /** The store's refusal of this schedule's save (`schedule:<id>`), until one succeeds. */
  declare error: ApiError | undefined;
  declare language: Language;
  /** Chosen from the schedule when the page opens, then by the person; undefined: not opened yet. */
  declare view: View | undefined;
  /** The week that is shown and edited; chosen as `view` is. */
  declare weekFor: WeekFor;
  declare block: number;
  declare point: number;
  /** The person chose that point; what the page selects itself is not to be dragged by a finger. */
  declare chosen: boolean;
  /** Why a typed text in the editor is not valid; undefined: there is none. */
  declare invalid: string | undefined;
  /** A field of the editor holds a text that the week does not. */
  declare typing: boolean;
  /** Counts the times the editor is told to clear such a text. */
  declare resets: number;
  private readonly form: ConfigDraft<ScheduleForm, ScheduleField, Weekday>;
  /** The house mode whose temperature `hm-schedule-house` reports as being typed. */
  private houseTyping: AbsenceMode | undefined = undefined;
  /** The week shown last, and the one that the editor made since. */
  private shown: DraftWeek | undefined = undefined;
  private edited: DraftWeek | undefined = undefined;
  private lastSave: SaveOutcome | undefined = undefined;
  /** Nothing could be sent in any state since the last save. */
  private unsent = false;

  constructor() {
    super();
    this.scheduleId = "";
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.language = "en";
    this.view = undefined;
    this.weekFor = "default";
    this.block = 0;
    this.point = 0;
    this.chosen = false;
    this.invalid = undefined;
    this.typing = false;
    this.resets = 0;
    this.form = new ConfigDraft<ScheduleForm, ScheduleField, Weekday>(this, {
      id: () => this.scheduleId,
      admin: () => this.me.role === "admin",
      state: () => this.state,
      error: () => this.error,
      invalid: () => this.invalidReason(translator(this.language)) !== undefined,
      typing: () => this.typing,
      key: scheduleKey,
      missing: (config, id) => scheduleIn(config, id) === undefined,
      read: (config, id) => {
        const document = scheduleIn(config, id);
        if (document === undefined) throw new Error("only a schedule the config holds is read");
        return scheduleForm(document);
      },
      edit: scheduleEdit,
      same: sameForm,
      changed: scheduleFields,
      take: takeScheduleField,
      split: scheduleParts,
      value: schedulePartValue,
    });
    new FormWatch(this, () => this.renderRoot.querySelector<HTMLElement>("h2"), this.form);
    this.addEventListener("hm-edit-schedule", (event) => {
      const { form } = this.form;
      const { fields, typing } = event.detail;
      if (form === undefined) return;
      const { houseModes } = fields;
      this.houseTyping = typing
        ? ABSENCE_MODES.find((mode) => houseModes?.[mode] !== form.houseModes[mode])
        : undefined;
      this.form.edit({ ...form, ...fields }, typing);
    });
    this.addEventListener("hm-edit-week", (event) => {
      this.setWeek(event.detail.week);
    });
    this.addEventListener("hm-select-point", (event) => {
      const { block, point, unasked } = event.detail;
      this.select(block, point, unasked !== true);
    });
    this.addEventListener("hm-show-advanced", (event) => {
      this.show("advanced");
      this.select(event.detail.block, event.detail.point, true);
      // The button that asked goes with its editor.
      void this.updateComplete.then(() => {
        this.renderRoot.querySelector("hm-week-advanced")?.focusPoint();
      });
    });
    this.addEventListener("hm-typing-text", (event) => {
      this.typing = event.detail.typing;
    });
    this.addEventListener("hm-invalid-text", (event) => {
      this.invalid = event.detail.reason;
    });
  }

  /** What the shown week's editor gets; undefined while the season has no week to show. */
  get editor(): WeekEditorProperties | undefined {
    const form = this.shownForm();
    if (form === undefined) return undefined;
    const { weekFor } = this;
    const kind = weekFor === "default" ? "week" : form.seasons[weekFor].kind;
    const own = weekFor === "default" ? form.week : form.seasons[weekFor].week;
    const week = kind === "week" ? own : form.week;
    if (kind === "off" || week === undefined) return undefined;
    return {
      week,
      presets: this.state?.presets,
      block: this.block,
      point: this.point,
      chosen: this.chosen,
      locked: kind !== "week" || this.locked,
      language: this.language,
      resets: this.resets,
    };
  }

  /** Whether nothing can be changed now: no admin, or the config not read, or a save in flight. */
  private get locked(): boolean {
    return this.form.form === undefined || this.form.busy;
  }

  /**
   * The refusal to show. One from an earlier visit is not: the document its paths count in went
   * with that visit's form.
   */
  private get refusal(): ApiError | undefined {
    return this.form.refusedConfig === undefined ? undefined : this.error;
  }

  private get schedule(): ScheduleView | undefined {
    return this.state?.schedules.find((candidate) => candidate.id === this.scheduleId);
  }

  /** The form over the config; the state's document while there is none. */
  private shownForm(): ScheduleForm | undefined {
    const { schedule } = this;
    return this.form.form ?? (schedule === undefined ? undefined : scheduleForm(schedule.document));
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("scheduleId")) {
      this.view = undefined;
      this.weekFor = "default";
      this.block = 0;
      this.point = 0;
      this.chosen = false;
      this.clearText();
    }
    const { schedule, state } = this;
    if (this.view === undefined && schedule !== undefined && state !== undefined) {
      this.view = openingView(schedule.document);
      this.weekFor = weekOfSeason(schedule.document, state);
    }
    const week = this.editor?.week;
    // The same place in a week that came from elsewhere is not the point that was chosen.
    // An edit back to the saved week is let go of, so that week is compared by its value.
    const known = [this.shown, this.edited];
    if (week === undefined || !known.some((one) => one !== undefined && sameWeek(week, one))) {
      this.chosen = false;
      // Nor are its days those that an open dialog of the editor was asked for.
      if (this.shown !== undefined) this.clearText();
    }
    // The form is still the one of the schedule before, so this week is not the new one's.
    this.shown = this.hasUpdated && changed.has("scheduleId") ? undefined : week;
    this.edited = undefined;
    if (week !== undefined) {
      const block = Math.min(this.block, week.length - 1);
      const point = Math.min(this.point, (week[block]?.points.length ?? 1) - 1);
      if (block !== this.block || point !== this.point) this.select(block, point, false);
    }
    const { outcome } = this.form;
    if (outcome !== this.lastSave) {
      this.lastSave = outcome;
      this.unsent = outcome?.kind === "saved";
    }
    this.unsent &&= state !== undefined && sendingBlock(state) !== undefined;
  }

  protected override updated(): void {
    if (this.error !== undefined && !this.form.busy && this.refusal === undefined) {
      emit(this, "hm-dismiss-error", { key: scheduleKey(this.scheduleId) });
    }
  }

  /** Lets go of what is typed in the editor and not in the draft. */
  private clearText(): void {
    this.invalid = undefined;
    this.typing = false;
    this.resets += 1;
  }

  private select(block: number, point: number, chosen: boolean): void {
    this.chosen = chosen;
    if (block === this.block && point === this.point) return;
    this.block = block;
    this.point = point;
    this.clearText();
  }

  private show(view: View): void {
    if (view === this.view) return;
    this.view = view;
    this.clearText();
  }

  private chooseWeek(weekFor: WeekFor): void {
    if (weekFor === this.weekFor) return;
    this.weekFor = weekFor;
    this.block = 0;
    this.point = 0;
    this.chosen = false;
    this.clearText();
  }

  /** An editor's change of the shown week; a season without its own week takes none. */
  private setWeek(week: DraftWeek): void {
    const form = this.form.form;
    const { editor, block } = this;
    if (form === undefined || editor?.locked !== false) return;
    // Another number of blocks (a split too), or a point less in the selected one: the same place
    // may hold another point. A half-typed text goes then, as when another block is chosen.
    const points = (of: DraftWeek): number => of[block]?.points.length ?? 0;
    if (week.length !== editor.week.length || points(week) < points(editor.week)) {
      this.chosen = false;
      this.clearText();
    }
    this.edited = week;
    if (this.weekFor === "default") this.form.edit({ ...form, week });
    else this.setSeason(this.weekFor, { kind: "week", week });
  }

  private setSeason(season: Season, setting: SeasonForm): void {
    const form = this.form.form;
    if (form === undefined) return;
    this.form.edit({ ...form, seasons: { ...form.seasons, [season]: setting } });
  }

  private chooseKind(season: Season, kind: SeasonForm["kind"]): void {
    const form = this.form.form;
    if (form === undefined) return;
    const { week } = form.seasons[season];
    this.clearText();
    // A week drawn before stays in the draft, also while another kind is chosen.
    this.setSeason(season, { kind, week: kind === "week" ? (week ?? form.week) : week });
  }

  /** Replaces the season's week with the default one; asks first when a day of it changes. */
  private copyDefault(season: Season, t: Translate): void {
    const form = this.form.form;
    if (form === undefined) return;
    const { week } = form;
    const copy = (): void => {
      this.clearText();
      this.setSeason(season, { kind: "week", week });
    };
    if (samePlans(form.seasons[season].week, week)) {
      copy();
      return;
    }
    const question = t("panel.schedule.copy_question", { season: t(`season.${season}`) });
    emit(this, "hm-confirm", { question, confirmed: copy });
  }

  /** Why a typed text keeps the schedule from being saved: the week editor's first. */
  private invalidReason(t: Translate): string | undefined {
    return this.invalid ?? houseModesProblem(this.form.draft, t);
  }

  /** A field that was not left yet may hold a text that the draft does not. */
  private save(): void {
    this.renderRoot.querySelector<HTMLElement & WeekEditorMethods>(".week-editor")?.takeText();
    this.form.save();
  }

  private readonly discard = (): void => {
    this.clearText();
    this.houseTyping = undefined;
    this.form.discard();
  };

  private readonly answers = {
    useTheirs: (part: ScheduleField): void => {
      // The week under a typed text is replaced.
      if (part === (this.weekFor === "default" ? "week" : this.weekFor)) this.clearText();
      this.form.useTheirs(part);
    },
    keepMine: (part: ScheduleField): void => {
      this.form.keepMine(part);
    },
  };

  private season(season: Season, form: ScheduleForm, t: Translate): TemplateResult {
    return seasonControls(
      season,
      form.seasons[season].kind,
      { admin: this.me.role === "admin", locked: this.locked },
      {
        choose: (kind) => {
          this.chooseKind(season, kind);
        },
        copyDefault: () => {
          this.copyDefault(season, t);
        },
      },
      t,
    );
  }

  /** The shown week in the chosen view. */
  private weekEditor(editor: WeekEditorProperties): TemplateResult {
    return this.view === "presets"
      ? html`<hm-week-presets
          class="week-editor"
          .week=${editor.week}
          .presets=${editor.presets}
          .block=${editor.block}
          .point=${editor.point}
          .locked=${editor.locked}
          .language=${editor.language}
          .resets=${editor.resets}
        ></hm-week-presets>`
      : html`<hm-week-advanced
          class="week-editor"
          .week=${editor.week}
          .presets=${editor.presets}
          .block=${editor.block}
          .point=${editor.point}
          .chosen=${editor.chosen}
          .locked=${editor.locked}
          .language=${editor.language}
          .resets=${editor.resets}
        ></hm-week-advanced>`;
  }

  private viewChooser(t: Translate): TemplateResult {
    return html`<div class="chooser view" role="group" aria-label=${t("panel.schedule.view")}>
      ${VIEWS.map(
        (view) =>
          html`<button
            type="button"
            data-view=${view}
            aria-pressed=${view === this.view ? "true" : "false"}
            @click=${() => {
              this.show(view);
            }}
          >
            ${t(VIEW_TEXTS[view])}
          </button>`,
      )}
    </div>`;
  }

  /** `now`: the saved week in force, which is marked whichever one is shown. */
  private weekChooser(now: WeekFor | undefined, t: Translate): TemplateResult {
    const weeks: readonly WeekFor[] = ["default", ...SEASONS];
    return html`<div
      class="chooser week-for"
      role="group"
      aria-label=${t("panel.schedule.week_for")}
    >
      <span class="muted" aria-hidden="true">${t("panel.schedule.week_for")}</span>
      ${weeks.map(
        (week) =>
          html`<button
            type="button"
            data-week=${week}
            aria-pressed=${week === this.weekFor ? "true" : "false"}
            @click=${() => {
              this.chooseWeek(week);
            }}
          >
            ${week === "default" ? t("panel.schedule.week_for.default") : t(`season.${week}`)}
            ${
              week === now
                ? html`<span class="now">· ${t("panel.schedule.week_for.now")}</span>`
                : nothing
            }
          </button>`,
      )}
    </div>`;
  }

  /**
   * The valves of the schedule's rooms. After a save they are counted only in a state of that
   * revision or a later one, as an earlier one still speaks of the week before.
   */
  private syncIn(state: StateView): ScheduleSync | undefined {
    const { outcome } = this.form;
    const old = outcome?.kind === "saved" && state.revision < outcome.revision;
    return old ? undefined : scheduleSync(state, this.scheduleId);
  }

  /** The last save, and what the valves of the schedule's rooms wait for. */
  private afterSave(sync: ScheduleSync | undefined, t: Translate): TemplateResult | typeof nothing {
    const { outcome } = this.form;
    if (outcome?.kind !== "saved") return nothing;
    const { revision } = outcome;
    const waiting = sync?.waiting ?? [];
    const count =
      sync === undefined
        ? undefined
        : sync.valves === 0
          ? t("panel.schedules.no_valves")
          : t("panel.schedules.up_to_date_of", { m: sync.inSync, n: sync.valves });
    const text = [t("panel.setup.saved", { revision }), count]
      .filter((part) => part !== undefined)
      .join(" · ");
    return html`<span>${text}</span>
      ${waiting.map((valve) => html`<span class="waiting">${waitingText(valve, t)}</span>`)}
      ${
        this.unsent && (sync === undefined || waiting.length > 0)
          ? html`<span class="waiting">${t("panel.saved.unsent")}</span>`
          : nothing
      }`;
  }

  /** The parts with unsaved changes; a text typed in the week editor is of the shown week. */
  private changedParts(): readonly ScheduleField[] {
    const { baseline, draft } = this.form;
    const changed =
      baseline === undefined || draft === undefined ? [] : scheduleFields(baseline, draft);
    const shown = this.weekFor === "default" ? "week" : this.weekFor;
    return this.typing ? [...changed, shown] : changed;
  }

  /** Why the bar is there: what keeps Save disabled, or that changes wait for it. */
  private barNote(t: Translate): string {
    const { conflict, unsaved, baseline, draft } = this.form;
    const refused = this.refusal === undefined ? undefined : t("panel.schedule.refused");
    // A temperature still being typed keeps Save disabled, but is not called wrong yet.
    const invalid = this.invalid ?? houseModesProblem(draft, t, this.houseTyping);
    if (invalid !== undefined) return invalid;
    if (conflict.length > 0 || unsaved || baseline === undefined || draft === undefined) {
      return waitingNote(this.form, refused, t, partNames(this.changedParts(), t));
    }
    const held = heldParts(baseline, draft).map((part) => t(`panel.schedule.held.${part}`));
    return [t("panel.schedule.held"), ...held].join(" ");
  }

  /** Away, Vacation and the child lock, with the reasons and questions about them. */
  private house(
    form: ScheduleForm,
    state: StateView,
    placed: PlacedRefusal<ScheduleField | "name"> | undefined,
  ): TemplateResult {
    // Only an admin's form has read the config, which alone holds the house's targets.
    const config = this.form.base?.config;
    const ignoring = state.rooms
      .filter((room) => room.scheduleId === this.scheduleId && room.houseModes === "ignore")
      .map((room) => room.name);
    return html`<hm-schedule-house
      .houseModes=${form.houseModes}
      .childLock=${form.childLock}
      .house=${{
        away: houseTarget(config, "away"),
        vacation: houseTarget(config, "vacation"),
        // As the other two: what a save relies on is the form's config, not a later state.
        childLock: houseLock(config) ?? state.childLock,
      }}
      .tracked=${houseTracked(state)}
      .ignoring=${ignoring}
      .locked=${this.locked}
      .language=${this.language}
    >
      ${partNotes(placed, this.form.conflict, this.answers, this.language, HOUSE_PARTS)}
    </hm-schedule-house>`;
  }

  /** In view while a draft is held, also one with nothing to save: it keeps the page from following. */
  private bar(name: string, t: Translate): TemplateResult {
    return saveBar(
      {
        busy: this.form.busy,
        canSave: this.form.canSave,
        save: () => {
          this.save();
        },
      },
      { title: name, note: this.barNote(t), save: t("panel.schedule.save") },
      () => {
        askToDiscard(this, this.form, this.discard, t);
      },
      t,
    );
  }

  override render(): TemplateResult | typeof nothing {
    const { schedule, state, weekFor, refusal, editor } = this;
    const form = this.shownForm();
    if (schedule === undefined || state === undefined || form === undefined) return nothing;
    const t = translator(this.language);
    const admin = this.me.role === "admin";
    const { gone, dropped, loadError } = this.form;
    const placed =
      refusal === undefined
        ? undefined
        : placeScheduleRefusal(schedule.id, this.form.refusedConfig, refusal, t);
    const sync = this.syncIn(state);
    // The line after a save counts them too.
    const headSync = this.form.outcome?.kind === "saved" ? undefined : sync;
    return html`${scheduleHead(schedule, form, state, headSync, !admin, this.language)}
      ${
        gone
          ? html`<p class="gone note bad" role="alert">
              ${t("panel.schedule.gone")}
              ${dropped === undefined ? nothing : droppedText(dropped.unanswered, t)}
            </p>`
          : nothing
      }
      ${
        admin && loadError !== undefined
          ? html`<p class="load-error note bad" role="alert">${errorText(loadError, t)}</p>`
          : nothing
      }
      <section>
        ${this.viewChooser(t)} ${this.weekChooser(weekInForce(schedule.document, state), t)}
        ${weekFor === "default" ? nothing : this.season(weekFor, form, t)}
        ${partNotes(placed, this.form.conflict, this.answers, this.language, WEEK_PARTS)}
        ${editor === undefined ? nothing : this.weekEditor(editor)}
        ${admin ? saveNotes(this.form, placed, t) : nothing}
        <div class="after-save muted" role="status">${this.afterSave(sync, t)}</div>
      </section>
      ${this.house(form, state, placed)}
      <hm-schedule-year
        .form=${form}
        .gated=${state.season?.outdoor.source !== undefined}
        .language=${this.language}
      ></hm-schedule-year>
      ${
        admin && (this.form.draft !== undefined || this.form.unsaved)
          ? this.bar(schedule.name, t)
          : nothing
      }`;
  }
}

customElements.define("hm-schedule-page", HmSchedulePage);

declare global {
  interface HTMLElementTagNameMap {
    "hm-schedule-page": HmSchedulePage;
  }
}

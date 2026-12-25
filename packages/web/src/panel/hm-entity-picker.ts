import type { EntityView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { EntityFilter } from "../api.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import { Modal, modalStyles } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

/**
 * Picks one Home Assistant entity, in a dialog: the entities that fit `filter`, with their area
 * and state, those of `areaId` first, less the `exclude`d ones and those that `fits` does not take,
 * filtered by the search text on name and entity id. Opening it asks the store for the list
 * (`hm-load-entities`); the list comes back through `list`. While the Home Assistant link is down it
 * says so instead of listing nothing. The search text is a draft, reset when the dialog opens.
 */
export class HmEntityPicker extends LitElement {
  static override properties = {
    open: { attribute: false },
    heading: { attribute: false },
    filter: { attribute: false },
    list: { attribute: false },
    exclude: { attribute: false },
    fits: { attribute: false },
    areaId: { attribute: false },
    language: { attribute: false },
    search: { state: true },
  };

  static override styles = [
    base,
    modalStyles,
    css`
      dialog {
        width: 520px;
      }
      .search {
        width: 100%;
        box-sizing: border-box;
      }
      .entity {
        display: grid;
        grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) 72px;
        gap: var(--hm-space-2);
        width: 100%;
        text-align: left;
        border: none;
        border-bottom: 1px solid var(--hm-border);
        border-radius: 0;
        background: none;
        padding: var(--hm-space-2) 0;
      }
      .name {
        font-weight: 500;
      }
      .id {
        overflow-wrap: anywhere;
      }
      p {
        margin: 0;
      }
    `,
  ];

  declare open: boolean;
  declare heading: string;
  declare filter: EntityFilter;
  /** The store's list for `filter`; undefined until it is asked for. */
  declare list: Loaded<readonly EntityView[]> | undefined;
  /** Entity ids not to offer (those already in use). */
  declare exclude: ReadonlySet<string>;
  /** Which of the list to offer, for what `filter` cannot say; undefined: all. */
  declare fits: ((entity: EntityView) => boolean) | undefined;
  /** The area whose entities are listed first; undefined: none is. */
  declare areaId: string | undefined;
  declare language: Language;
  declare search: string;

  constructor() {
    super();
    this.open = false;
    this.heading = "";
    this.filter = {};
    this.list = undefined;
    this.exclude = new Set();
    this.fits = undefined;
    this.areaId = undefined;
    this.language = "en";
    this.search = "";
    new Modal(this, {
      busy: () => false,
      changed: () => this.search !== "",
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("open") && this.open) {
      this.search = "";
      emit(this, "hm-load-entities", { filter: this.filter });
    }
  }

  private readonly onSearch = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) this.search = event.target.value;
  };

  private readonly close = (): void => {
    emit(this, "hm-close-picker", {});
  };

  private shown(entities: readonly EntityView[]): readonly EntityView[] {
    const words = this.search.trim().toLowerCase();
    const fits = entities.filter(
      (entity) =>
        !this.exclude.has(entity.entityId) &&
        this.fits?.(entity) !== false &&
        (words === "" ||
          entity.name.toLowerCase().includes(words) ||
          entity.entityId.toLowerCase().includes(words)),
    );
    const here = (entity: EntityView): number => (entity.areaId === this.areaId ? 0 : 1);
    return [...fits].sort((a, b) => here(a) - here(b));
  }

  private body(t: Translate): TemplateResult {
    const list = this.list;
    if (list === undefined || list.kind === "loading") {
      return html`<p class="muted loading">${t("panel.picker.loading")}</p>`;
    }
    if (list.kind === "failed") {
      return list.error.code === "ha_link_missing"
        ? html`<p class="note bad link-down" role="alert">${t("panel.picker.link_down")}</p>`
        : html`<p class="note bad" role="alert">${errorText(list.error, t)}</p>`;
    }
    const shown = this.shown(list.value);
    if (shown.length === 0) return html`<p class="muted empty">${t("panel.picker.empty")}</p>`;
    return html`${shown.map(
      (entity) =>
        html`<button
          type="button"
          class="entity"
          data-entity=${entity.entityId}
          @click=${() => {
            emit(this, "hm-pick-entity", { entityId: entity.entityId, name: entity.name });
          }}
        >
          <span>
            <span class="name">${entity.name}</span><br />
            <span class="id muted">${entity.entityId}</span>
          </span>
          <span class="muted">${entity.areaName ?? ""}</span>
          <span>${entity.state ?? ""}</span>
        </button>`,
    )}`;
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.open) return nothing;
    const t = translator(this.language);
    return html`<dialog aria-label=${this.heading}>
      <div class="dialog">
        <div class="head">
          <h2 tabindex="-1">${this.heading}</h2>
          <button type="button" class="close" @click=${this.close}>
            ${t("panel.picker.close")}
          </button>
        </div>
        <input
          type="search"
          class="search"
          aria-label=${t("panel.picker.search")}
          placeholder=${t("panel.picker.search")}
          .value=${live(this.search)}
          @input=${this.onSearch}
        />
        ${this.body(t)}
      </div>
    </dialog>`;
  }
}

customElements.define("hm-entity-picker", HmEntityPicker);

declare global {
  interface HTMLElementTagNameMap {
    "hm-entity-picker": HmEntityPicker;
  }
}

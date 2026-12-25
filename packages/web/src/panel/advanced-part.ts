import { css, html, nothing } from "lit";
import type { LitElement, ReactiveController, TemplateResult } from "lit";
import type { Translate } from "../i18n.ts";
import type { SettingsDraft } from "./settings-draft.ts";
import type { SettingField } from "./settings-form.ts";

/**
 * "Advanced" of a settings page: the group of its rare settings, closed at first. A refusal of one of
 * them opens it, and so does a question about one; while something in it keeps the changes from being
 * saved, a closed one says so. Its rows are there while it is closed, as they may hold a typed text.
 */
export class AdvancedPart implements ReactiveController {
  private readonly host: LitElement;
  private readonly settings: SettingsDraft;
  private readonly ids: ReadonlySet<string>;
  private open = false;
  /** The refused save and the questions that it was opened for last. */
  private openedFor: Readonly<{ refused: unknown; asked: string }> = {
    refused: undefined,
    asked: "",
  };

  constructor(host: LitElement, settings: SettingsDraft, fields: readonly SettingField[]) {
    this.host = host;
    this.settings = settings;
    this.ids = new Set(fields.map(({ id }) => id));
    host.addController(this);
  }

  hostUpdate(): void {
    const { form, placed } = this.settings;
    const refused = [...(placed?.fields.keys() ?? [])].some((id) => this.ids.has(id));
    const asked = form.conflict.map(({ field }) => field);
    const now = {
      refused: refused ? form.refusedConfig : undefined,
      // All of them: an answer elsewhere leads the focus to the one in here.
      asked: asked.some((id) => this.ids.has(id)) ? asked.join() : "",
    };
    const { openedFor: before } = this;
    // Once for each: who closes it then has seen what is in it.
    const news =
      (now.refused !== undefined && now.refused !== before.refused) ||
      (now.asked !== "" && now.asked !== before.asked);
    if (news) this.open = true;
    this.openedFor = now;
  }

  /** The part; `holds` says what is in it while it is closed. */
  render(holds: string, rows: TemplateResult, t: Translate): TemplateResult {
    const { open } = this;
    const part = this.host.renderRoot.querySelector(".advanced-rows");
    const waits =
      this.settings.refusesIn(part) || [...this.settings.disputed].some((id) => this.ids.has(id));
    return html`<section>
      <h3>
        <button
          type="button"
          class="advanced"
          aria-expanded=${open ? "true" : "false"}
          aria-controls="advanced-rows"
          @click=${() => {
            this.open = !open;
            this.host.requestUpdate();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
          ${t("panel.settings.group.advanced")}
        </button>
      </h3>
      ${open ? nothing : html`<p class="muted">${holds}</p>`}
      ${
        waits && !open
          ? html`<p class="waits" role="status">${t("panel.settings.advanced_waits")}</p>`
          : nothing
      }
      <div class="advanced-rows" id="advanced-rows" ?hidden=${!open}>${rows}</div>
    </section>`;
  }
}

export const advancedStyles = css`
  .advanced {
    display: flex;
    align-items: center;
    gap: var(--hm-space-2);
    font-weight: 500;
  }
  .advanced svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
  }
  .advanced[aria-expanded="true"] svg {
    transform: rotate(90deg);
  }
  .advanced-rows:not([hidden]) {
    display: flex;
    flex-direction: column;
    gap: var(--hm-space-3);
  }
  .waits {
    color: var(--hm-text-danger);
  }
`;

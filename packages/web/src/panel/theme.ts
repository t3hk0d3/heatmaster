import { css } from "lit";

/**
 * The panel's colours, spacing and type, as CSS custom properties on `hm-app`. Custom properties
 * inherit through shadow roots, so every element below reads them. Dark values follow
 * `prefers-color-scheme` (the iframe cannot read Home Assistant's theme). Values from the sketches.
 * `--hm-border` only separates; what can be tapped or typed in has `--hm-border-control`, which
 * reaches 3:1 on every surface, as the text colours reach 4.5:1.
 */
export const theme = css`
  :host {
    color-scheme: light;
    --hm-bg: #f3f5f7;
    --hm-surface-1: #eaeef2;
    --hm-surface-2: #ffffff;
    --hm-text-primary: #182028;
    --hm-text-secondary: #56616d;
    --hm-text-muted: #616c78;
    --hm-border: #d5dbe2;
    --hm-border-control: #7b8590;
    --hm-border-danger: #e3a39d;
    --hm-bg-accent: #e1edfb;
    --hm-text-accent: #1a569c;
    --hm-bg-warning: #fbe9c6;
    --hm-text-warning: #8a4b06;
    --hm-fill-warning: #e08a1a;
    --hm-bg-success: #dff2e7;
    --hm-text-success: #1c6e45;
    --hm-bg-danger: #fce5e2;
    --hm-text-danger: #a8261d;
    --hm-preset-comfort: #b25e00;
    --hm-preset-eco: #2f6fbf;
    --hm-preset-frost: #00737f;
    --hm-preset-boost: #c0392b;
    --hm-preset-custom: #7a52b3;
    --hm-shadow: 0 6px 20px rgba(0, 0, 0, 0.1);
    --hm-radius: 8px;
    --hm-radius-large: 12px;
    --hm-space-1: 4px;
    --hm-space-2: 8px;
    --hm-space-3: 12px;
    --hm-space-4: 16px;
    --hm-space-5: 24px;
    --hm-font-body: system-ui, -apple-system, "Segoe UI", sans-serif;
    --hm-font-size: 14px;
    --hm-font-size-small: 12px;
    --hm-font-size-title: 17px;
  }

  @media (prefers-color-scheme: dark) {
    :host {
      color-scheme: dark;
      --hm-bg: #12161b;
      --hm-surface-1: #252c35;
      --hm-surface-2: #1b2128;
      --hm-text-primary: #e8edf2;
      --hm-text-secondary: #a3adb8;
      --hm-text-muted: #8d97a3;
      --hm-border: #333c47;
      --hm-border-control: #76818d;
      --hm-border-danger: #7a322c;
      --hm-bg-accent: #17355a;
      --hm-text-accent: #9cc6f5;
      --hm-bg-warning: #4a3209;
      --hm-text-warning: #f3c477;
      --hm-fill-warning: #e59a2e;
      --hm-bg-success: #143a27;
      --hm-text-success: #8fd6ae;
      --hm-bg-danger: #4a1b17;
      --hm-text-danger: #f2a39c;
      --hm-preset-comfort: #e59a2e;
      --hm-preset-eco: #6ea8e8;
      --hm-preset-frost: #4fc3d1;
      --hm-preset-boost: #f0776c;
      --hm-preset-custom: #b795e6;
      --hm-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
    }
  }
`;

/** Controls, chips and notes as every element draws them. */
export const base = css`
  :host {
    font-family: var(--hm-font-body);
    font-size: var(--hm-font-size);
    line-height: 1.5;
    color: var(--hm-text-primary);
    font-variant-numeric: tabular-nums;
  }

  a {
    color: var(--hm-text-accent);
  }

  button {
    font: inherit;
    color: var(--hm-text-primary);
    background: transparent;
    border: 1px solid var(--hm-border-control);
    border-radius: var(--hm-radius);
    padding: var(--hm-space-1) var(--hm-space-3);
    cursor: pointer;
  }

  select,
  input:not([type="checkbox"]):not([type="radio"]) {
    font: inherit;
    font-size: var(--hm-font-size);
    color: var(--hm-text-primary);
    background-color: var(--hm-surface-2);
    border: 1px solid var(--hm-border-control);
    border-radius: var(--hm-radius);
    padding: var(--hm-space-1) var(--hm-space-2);
    box-sizing: border-box;
    max-width: 100%;
  }

  select:disabled,
  input:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  summary {
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  button[aria-pressed="true"] {
    background: var(--hm-surface-1);
  }

  a:focus-visible,
  button:focus-visible,
  select:focus-visible,
  input:focus-visible,
  textarea:focus-visible,
  summary:focus-visible {
    outline: 2px solid var(--hm-text-accent);
    outline-offset: 2px;
  }

  /* A heading that takes the focus for a screen reader is no control. */
  [tabindex="-1"]:focus-visible {
    outline: none;
  }

  .muted {
    font-size: var(--hm-font-size-small);
    color: var(--hm-text-secondary);
  }

  /* Read out, but not shown. */
  .unseen {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .chip {
    font-size: 11px;
    padding: 2px var(--hm-space-2);
    border-radius: var(--hm-radius);
    white-space: nowrap;
    background: var(--hm-surface-1);
    color: var(--hm-text-secondary);
  }

  .chip.warning {
    background: var(--hm-bg-warning);
    color: var(--hm-text-warning);
  }

  .chip.ok {
    background: var(--hm-bg-success);
    color: var(--hm-text-success);
  }

  .chip.error,
  .chip.critical {
    background: var(--hm-bg-danger);
    color: var(--hm-text-danger);
  }

  .note {
    border-radius: var(--hm-radius);
    padding: var(--hm-space-2) var(--hm-space-3);
    background: var(--hm-surface-1);
    color: var(--hm-text-secondary);
    margin: 0 0 var(--hm-space-3);
  }

  .note.bad {
    background: var(--hm-bg-danger);
    color: var(--hm-text-danger);
  }

  .lock-hint {
    display: inline-flex;
    align-items: center;
    gap: var(--hm-space-1);
  }

  .lock-hint svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
  }

  /* A finger needs 44 px; a link or label drawn as a control takes it with the class "tap". */
  @media (pointer: coarse), (max-width: 600px) {
    button,
    select,
    input:not([type="checkbox"]):not([type="radio"]),
    summary {
      min-height: 44px;
    }

    button {
      min-width: 44px;
    }

    summary {
      padding-block: 11px;
      box-sizing: border-box;
    }

    .tap {
      display: flex;
      align-items: center;
      min-height: 44px;
      box-sizing: border-box;
    }
  }
`;

/** A room's badge colours (`RoomBadge` in `room-line.ts`), for its card, tile and the legend. */
export const badges = css`
  .badge {
    font-size: 11px;
    padding: 2px var(--hm-space-2);
    border-radius: var(--hm-radius);
    white-space: nowrap;
    background: var(--hm-surface-1);
    color: var(--hm-text-secondary);
  }

  .badge.heating {
    background: var(--hm-bg-warning);
    color: var(--hm-text-warning);
  }

  .badge.window,
  .badge.away,
  .badge.vacation,
  .badge.season_off,
  .badge.override {
    background: var(--hm-bg-accent);
    color: var(--hm-text-accent);
  }

  .badge.problem {
    background: var(--hm-bg-danger);
    color: var(--hm-text-danger);
  }

  .badge.at_target {
    background: var(--hm-bg-success);
    color: var(--hm-text-success);
  }
`;

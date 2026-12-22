import { html } from "lit";

/** The lock beside a control or group only an admin may change. */
export const LOCK_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
</svg>`;

/** The bin on a button that deletes one thing of a list. */
export const DELETE_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M5 7h14 M9 7V4h6v3 M7 7l1 13h8l1-13" />
</svg>`;

/** The three dots of a row's menu button. */
export const OPTIONS_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true">
  <path
    d="M10 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M10 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0"
  />
</svg>`;

import { css } from "lit";

/** A settings page: its heading, and its groups one under the other, each in a frame of its own. */
export const settingsPageStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    gap: var(--hm-space-3);
  }
  h2,
  h3 {
    font-weight: 500;
    margin: 0;
  }
  h2 {
    font-size: var(--hm-font-size-title);
  }
  h3 {
    font-size: var(--hm-font-size);
  }
  p {
    margin: 0;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--hm-space-3);
    padding: var(--hm-space-3) var(--hm-space-4);
    background: var(--hm-surface-2);
    border: 1px solid var(--hm-border);
    border-radius: var(--hm-radius-large);
  }
`;

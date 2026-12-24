import { css } from "lit";
import type { LitElement, ReactiveController } from "lit";
import { emit } from "./panel-events.ts";

/** What a dialog's element tells its `Modal`. */
export type ModalOwner = Readonly<{
  /** A call of the dialog is in flight: nothing closes it meanwhile. */
  busy(): boolean;
  /** The person changed something in it: a tap outside does not close it. */
  changed(): boolean;
  /** Asks for the dialog to be closed, as its Close button does. */
  close(): void;
}>;

/** The focused element, looked up through shadow roots; undefined when nothing has the focus. */
export function deepActive(page: Document): HTMLElement | undefined {
  let active = page.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active instanceof HTMLElement && active !== page.body ? active : undefined;
}

/** The routed page's heading (`data-page-title`), looked up through shadow roots. */
function pageTitle(root: Document | ShadowRoot): HTMLElement | undefined {
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    if (element.dataset.pageTitle !== undefined) return element;
    const inner = element.shadowRoot === null ? undefined : pageTitle(element.shadowRoot);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** Focuses `target`; the page title when it is gone or cannot take the focus. */
function giveFocus(page: Document, target: HTMLElement | undefined): void {
  if (target?.isConnected === true) {
    target.focus();
    if (deepActive(page) === target) return;
  }
  pageTitle(page)?.focus();
}

/** The control that had the focus is gone or can no longer be used. */
function focusIsLost(page: Document): boolean {
  const active = deepActive(page);
  return active === undefined || active.matches(":disabled");
}

/**
 * Focuses `target` when the control that had the focus is gone or can no longer be used, so that a
 * keyboard goes on from there; a control focused since keeps it. The page does not scroll.
 */
export function takeLostFocus(target: HTMLElement | null): void {
  if (target === null) return;
  if (focusIsLost(target.ownerDocument)) target.focus({ preventScroll: true });
}

/**
 * As `takeLostFocus`, for a question that has to be answered: the page scrolls to it, once
 * everything that came with it has its place. The question itself takes the focus, not an answer, so
 * that a key pressed again answers nothing.
 */
export function askWithFocus(question: HTMLElement): void {
  if (!focusIsLost(question.ownerDocument)) return;
  question.focus({ preventScroll: true });
  requestAnimationFrame(() => {
    question.scrollIntoView({ block: "nearest" });
  });
}

/**
 * Makes the `<dialog>` its element renders a modal one, for as long as the element renders it:
 * opens it with `showModal()`, focuses its heading, closes it on Escape (or the browser's own
 * close request, such as Android's back gesture) and on a tap outside, and gives the focus back to
 * what had it. The element renders the dialog only while it is open, puts all of its content in
 * one child (so a tap on the dialog itself is a tap outside), and gives its `h2` a `tabindex` of
 * -1.
 */
export class Modal implements ReactiveController {
  private readonly host: LitElement;
  private readonly owner: ModalOwner;
  private dialog: HTMLDialogElement | undefined = undefined;
  private opener: HTMLElement | undefined = undefined;
  /** Names what gets the focus instead of the opener, for a change that may have disabled it. */
  next: (() => HTMLElement | null) | undefined = undefined;
  /** The last press began inside: a selection dragged out of the dialog is no tap outside. */
  private pressedInside = false;

  constructor(host: LitElement, owner: ModalOwner) {
    this.host = host;
    this.owner = owner;
    host.addController(this);
  }

  hostUpdated(): void {
    const found = this.host.renderRoot.querySelector("dialog") ?? undefined;
    if (found === this.dialog) return;
    if (this.dialog !== undefined) {
      giveFocus(this.host.ownerDocument, this.next?.() ?? this.opener);
    }
    this.dialog = found;
    if (found !== undefined) this.show(found);
  }

  hostDisconnected(): void {
    if (this.dialog === undefined) return;
    this.dialog = undefined;
    const page = this.host.ownerDocument;
    const opener = this.opener;
    // The page that replaces this one has rendered its title by then.
    setTimeout(() => {
      if (deepActive(page) === undefined) giveFocus(page, opener);
    });
  }

  private show(dialog: HTMLDialogElement): void {
    this.opener = deepActive(this.host.ownerDocument);
    this.next = undefined;
    this.pressedInside = false;
    dialog.addEventListener("keydown", this.onKey);
    dialog.addEventListener("cancel", this.onCancel);
    dialog.addEventListener("close", this.onClose);
    dialog.addEventListener("pointerdown", this.onPress);
    dialog.addEventListener("click", this.onClick);
    dialog.showModal();
    dialog.querySelector<HTMLElement>("h2")?.focus();
    emit(this.host, "hm-overlay-opened", {});
  }

  private requestClose(): void {
    if (!this.owner.busy()) this.owner.close();
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.isComposing) return;
    // Else the browser would close the dialog itself, asked or not.
    event.preventDefault();
    this.requestClose();
  };

  private readonly onCancel = (event: Event): void => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this.requestClose();
  };

  /** The browser closed the dialog by itself: it stays open until its element lets it go. */
  private readonly onClose = (event: Event): void => {
    const dialog = this.dialog;
    if (dialog === undefined || event.currentTarget !== dialog || !dialog.isConnected) return;
    dialog.showModal();
    this.requestClose();
  };

  private readonly onPress = (event: Event): void => {
    this.pressedInside = event.target !== event.currentTarget;
  };

  private readonly onClick = (event: Event): void => {
    const outside = event.target === event.currentTarget && !this.pressedInside;
    this.pressedInside = false;
    if (outside && !this.owner.changed()) this.requestClose();
  };
}

/** The frame of every dialog: `<dialog>`, in it one `.dialog` with a `.head` row and its content. */
export const modalStyles = css`
  dialog {
    border: none;
    padding: 0;
    background: transparent;
    color: inherit;
    width: 480px;
    max-width: calc(100% - 2 * var(--hm-space-4));
    max-height: calc(100% - 2 * var(--hm-space-5));
    margin: var(--hm-space-5) auto auto;
    overflow-y: auto;
    overscroll-behavior: contain;
    border-radius: var(--hm-radius-large);
    box-shadow: var(--hm-shadow);
  }
  dialog::backdrop {
    background: rgba(0, 0, 0, 0.35);
  }
  .dialog {
    background: var(--hm-surface-2);
    border: 1px solid var(--hm-border);
    border-radius: var(--hm-radius-large);
    padding: var(--hm-space-4);
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: var(--hm-space-2);
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--hm-space-2);
    flex-wrap: wrap;
  }
  .head .close {
    margin-left: auto;
  }
  h2 {
    font-size: var(--hm-font-size-title);
    font-weight: 500;
    margin: 0;
  }
`;
